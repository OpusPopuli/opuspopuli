import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { METRICS_OBSERVER, type MetricsObserver } from '@opuspopuli/common';
import { DbService, Prisma } from '@opuspopuli/relationaldb-provider';
import { escapeRegExp, type Representative } from '@opuspopuli/common';
import { CommitteeScope } from './committee-scope';
import { BioGeneratorService } from './bio-generator.service';
import { CommitteeSummaryGeneratorService } from './committee-summary-generator.service';
import { LegislativeCommitteeLinkerService } from './legislative-committee-linker.service';
import { LegislativeCommitteeDescriptionGeneratorService } from './legislative-committee-description-generator.service';
import { EntityActivitySummaryGeneratorService } from './entity-activity-summary-generator.service';
import { repSyncTracker } from './sync-phase-logger';
import {
  stripLeadingZerosFromExternalId,
  isLikelyValidBio,
  extractLastName,
} from './region.service';
import { recordClaims } from './claim-recorder';
import {
  requireSyncRegion,
  withRegionQualifiedIds,
} from './region-external-id';
import type { UpsertByExternalId } from './propositions-sync.service';
import {
  ACTIVITY_SUMMARY_QUEUE,
  COMMITTEE_DESCRIPTION_QUEUE,
  COMMITTEE_SUMMARY_QUEUE,
  REPRESENTATIVE_BIO_QUEUE,
  type ActivitySummaryJobData,
  type CommitteeDescriptionJobData,
  type CommitteeSummaryJobData,
  type RepresentativeBioJobData,
} from '@opuspopuli/queue-provider';
import { ChildJobQueues } from 'src/common/child-jobs/child-job-queues';
import { PipelineJobService } from './pipeline-job.service';
import { RegionCacheService } from './region-cache.service';
import {
  cancellationOf,
  runOutputLane,
  type LaneResult,
  type OutputLaneDeps,
  type OutputTarget,
} from './output-lane';
import type { ActivityTarget } from './entity-activity-summary-generator.service';

/** A generator's stale outputs, and how many were already current. */
interface Selection<T extends OutputTarget> {
  readonly pending: readonly T[];
  readonly current: number;
}

const EMPTY_SELECTION: Selection<never> = Object.freeze({
  pending: Object.freeze([]),
  current: 0,
});

type RepTracker = ReturnType<typeof repSyncTracker>;

/** A generator that is not bound ran no lane. */
const NO_LANE: LaneResult = Object.freeze({ written: 0, aborted: false });

/**
 * Minimal provider contract for representatives data type.
 */
export interface RepresentativesProvider {
  getName?(): string;
  fetchRepresentatives(limit?: number): Promise<Representative[]>;
}

/**
 * Plugin-scoped context that affects representative normalization /
 * district sanitization / bio-junk filtering. Owned by the orchestrator
 * (set by the plugin-lifecycle code; the plugin extraction in #828 Step 6
 * will lift this into its own service) and passed in per-sync.
 */
export interface RepresentativesPluginContext {
  /** Plugin-supplied region identifier, used when seeding `rep.regionId` for bio generation. */
  regionName: string | undefined;
  /** Whether the active plugin asked us to strip leading zeros from district external ids. */
  normalizeDistrict: boolean;
  /** Plugin-supplied noise regexes used to discard junk bio scrapes. */
  bioNoisePatterns: RegExp[];
  bioTrimPatterns: RegExp[];
}

/** The rep's archived page as a relation write, or nothing to write. */
function archivedPage(
  rep: Representative,
): { connect: { id: string } } | undefined {
  return rep.sourceVersionId
    ? { connect: { id: rep.sourceVersionId } }
    : undefined;
}

/**
 * Owns the representatives data-type sync (extracted from RegionSyncService
 * as #828 Step 3). Phases: discover → extract_and_upsert → detail_crawl
 * (marker; inlined into the plugin layer) → bio_generation → prune_stale
 * (marker).
 *
 * District helper from the original location (`deriveDistrictFromExternalId`)
 * stays in `region.service.ts` for now — moving it requires a touched
 * surface bigger than this PR; tracked as a follow-up in #828.
 */
/**
 * The AI attribution columns, nulled — but only for a bio that came from a
 * scrape (#1391).
 *
 * `bioClaims`, `bioPromptHash`, `bioPromptVersion`, `bioLlmModel` and
 * `bioLlmDigest` are written exclusively by the generation path
 * (`BioGeneratorService.persistBio`). Nothing in the scraped path could clear
 * them, and the upsert passes `undefined` — which Prisma reads as "leave
 * alone" — so a scraped bio inherited whatever the last generated one claimed:
 * a verbatim government page attributed to nemotron, with a prompt hash and
 * per-sentence claims for sentences no longer present.
 *
 * Returns an EMPTY object in every other case, so a sync that scraped no bio
 * leaves the existing bio and its attribution untouched. That distinction is
 * the whole point: clearing unconditionally would wipe the attribution off
 * every legitimately generated bio on the next sync.
 */
export function clearedAiAttribution(
  rep: Representative,
): Partial<Prisma.RepresentativeUpdateInput> {
  const isScraped = Boolean(rep.bio) && rep.bioSource === 'scraped';
  if (!isScraped) return {};

  return {
    // `bio_claims` is JSONB, so Prisma's generated types accept
    // `NullableJsonNullValueInput | InputJsonValue | undefined` — NOT a
    // literal `null`. Measured, because the distinction matters: a literal
    // null here is a compile error (TS2322), while at RUNTIME Prisma accepts
    // it and clears the column. So the first version of this helper was
    // type-unsound rather than broken, and relied on undocumented leniency.
    //
    // It typechecked only because the return type was `Record<string, null>`
    // and the value is SPREAD into the update — which erased the field types.
    // Typing the return as `Partial<Prisma.RepresentativeUpdateInput>` is the
    // durable fix: the spread is now checked, so a future literal null fails
    // the build instead of passing silently.
    //
    // `Prisma.DbNull` also matches this repo's existing precedent —
    // `toJsonField` in civics-sync.service.ts exists for exactly this.
    bioClaims: Prisma.DbNull,
    // These are nullable scalars, where a literal null is correct.
    bioPromptHash: null,
    bioPromptVersion: null,
    bioLlmModel: null,
    bioLlmDigest: null,
    // The AI run's key and timestamp too (#1450). Left behind, the receipt
    // read model provenance off official text — it no longer does, but the
    // row should not carry a generation time for text no model generated —
    // and an old key could later read as "current" for a bio that is not.
    bioSourceHash: null,
    bioConfigHash: null,
    bioGeneratedAt: null,
  };
}

/**
 * Strip page chrome from a scraped bio (#1382 follow-up).
 *
 * A container selector that captures the biography also captures the heading
 * above it and the call-to-action below. Measured on the first 20 scraped
 * Senate bios: 15 carried a leading heading, 8 a trailing CTA.
 *
 *   "Meet Senator Angelique Ashby Senator Ashby was elected in 2022…"
 *   "Representing California Senate District 7 State Senator Jesse Arreguín
 *    A lifelong advocate for economic and social justice…"
 *   "…a city that works for more of us. Read Bio"
 *
 * Purely pattern-driven, from region config. Two heuristics were tried first
 * and both were wrong, which is why this does no inference at all:
 *
 *  - Matching `Senator\s+<Capitalised words>` produced "Arreguín A lifelong
 *    advocate…" — it guessed where the name ended and split it in half.
 *  - Anchoring on the rep's surname then trimming through its first
 *    occurrence could not tell chrome from prose: it turned the perfectly good
 *    "Senator Ashby was elected in 2022…" into "was elected in 2022…",
 *    because a bio may legitimately open by naming its subject.
 *
 * The wording of both the heading and the CTA is a property of one caucus
 * template, not of representatives, so it lives in `bioTrimPatterns` beside
 * `bioNoisePatterns` rather than being inferred here.
 */
export function trimBioChrome(
  bio: string,
  trimPatterns: RegExp[] = [],
): string {
  let out = bio;
  for (const pattern of trimPatterns) {
    // Collapse and trim after EACH pattern, not once at the end. Patterns are
    // `^`-anchored and applied in order, so a leading space left behind by an
    // earlier one stops every later pattern from matching: `^Body\s+` on
    // "Body Meet Senator Steve Padilla…" left " Meet Senator…", and
    // `^Meet Senator\s+` then missed it. Measured — it was the one page of 16
    // that kept its chrome.
    out = collapseKeepingParagraphs(out.replace(pattern, ' '));
  }
  return out;
}

/**
 * Collapse whitespace, keeping a bio's paragraph breaks (#1617): spaces
 * and stray single line breaks become one space, and a blank line stays one
 * blank line. A bio stored as one line read as a wall of text.
 */
export function collapseKeepingParagraphs(text: string): string {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.replaceAll(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n\n');
}

/**
 * How many whitespace-separated tokens may precede the surname in a heading.
 *
 * Observed forms are "<First> <Last>" and "<First> <Middle> <Last>"; 3 leaves
 * margin for a two-word surname like "Gómez Reyes" without reaching so far
 * into prose that an incidental surname mention could anchor a match.
 */
const MAX_TOKENS_BEFORE_SURNAME = 3;

/**
 * Strip a leading name heading left behind by {@link trimBioChrome} (#1381).
 *
 * The configured patterns remove the heading's PREFIX — `^Meet Senator\s+`,
 * `^Representing California Senate District \d+ State Senator\s+` — and the
 * name itself is what remains, because the name is the variable part the
 * pattern could not name:
 *
 *   "Meet Senator Angelique Ashby Senator Ashby was elected in 2022…"
 *     → pattern → "Angelique Ashby Senator Ashby was elected in 2022…"
 *     → here    → "Senator Ashby was elected in 2022…"
 *
 * ── Why this is not the heuristic that was rejected ─────────────────────────
 *
 * {@link trimBioChrome} records that anchoring on the surname and trimming
 * through its first occurrence was tried and abandoned, because it turned the
 * perfectly good "Senator Ashby was elected in 2022…" into "was elected in
 * 2022…". It could not tell chrome from prose.
 *
 * The missing discriminator is what FOLLOWS the name. A heading is followed by
 * the start of a new sentence — a capital letter. Prose that opens by naming
 * its subject is followed by that subject's VERB, in lower case:
 *
 *   "Jesse Arreguín A lifelong advocate…"    → capital → heading, strip
 *   "Tim Grayson Elected to represent…"      → capital → heading, strip
 *   "Senate President pro Tempore Monique Limón was elected…"
 *                                            → "was"  → prose, keep
 *
 * Measured over the 9 Senate pages that yield a bio: 5 carry a bare leading
 * name, every one of them followed by a capital; the one page whose title IS
 * its prose (sd21) is followed by a lower-case verb and is left alone. The
 * same test protects the case that killed the old heuristic — "Senator Ashby
 * was elected" keeps its subject, because "was" is lower case.
 *
 * It anchors on the SURNAME, not the full name, because the roster name and
 * the page's own name disagree: the roster says "Timothy S. Grayson" and
 * "Stephen C. Padilla" where the pages say "Tim Grayson" and "Steve Padilla".
 * Matching the full name would miss exactly those.
 *
 * Non-letters between the name and the next sentence are consumed, which also
 * takes the stray `-->` that leaks into sd18's extracted text.
 *
 * Fails safe in both directions: no surname match, or a lower-case word after
 * it, leaves the bio untouched. A missed heading is cosmetic; a severed
 * opening clause is published prose about a named person.
 *
 * @param bio - Bio text, already through {@link trimBioChrome}
 * @param name - The representative's name as the roster gives it
 * @returns The bio without its leading name heading
 */
export function trimLeadingName(bio: string, name: string): string {
  const surname = extractLastName(name);
  if (!surname) return bio;
  bio = trimTitleBlock(bio, surname);

  const heading = new RegExp(
    `^(?:\\S+\\s+){0,${MAX_TOKENS_BEFORE_SURNAME}}?` +
      escapeRegExp(surname) +
      // At least one non-letter, then a capital: the start of a new
      // sentence. `+` rather than `*` is what makes the surname match end on
      // a word boundary. Zero-width would let a surname that merely PREFIXES
      // the next word sever it — "LeeAnn Smith Is…" against surname "Lee"
      // would publish "Ann Smith Is…". A `\\b` cannot do this job: JS word
      // boundaries are ASCII, so a surname ending in an accented letter has
      // no boundary before a space and would never match.
      //
      // An opening bracket never ends a heading: it opens a parenthetical
      // that belongs to the sentence. "Supervisor Lisa Gauthier (Go-shay) was
      // elected…" read the "G" of the pronunciation as a new sentence and
      // published "Go-shay) was elected…".
      //
      // Nor does a comma: it carries the sentence on, into the post-nominal
      // letters a member signs with. "Dr. Corey A. Jackson, DSW, MSW, was
      // elected…" published "DSW, MSW, was elected…" (#1617).
      '[^\\p{L}([{,]+(?=\\p{Lu})',
    'u',
  );

  return bio.replace(heading, '').trim();
}

/**
 * A scraped bio without the page's chrome and headings, as the sync stores
 * it.
 *
 * The title block goes first, so a pattern anchored at the start meets what
 * follows it: sd31 sets "Ver en Español" under "Biography / Senator /
 * Sabrina Cervantes" (#1617). The leading-name trim comes after the
 * patterns, because the name is what they leave behind — they strip a
 * heading's fixed prefix, not its variable part — and it strips a title
 * block that chrome stood in front of.
 */
export function cleanScrapedBio(
  bio: string,
  name: string,
  trimPatterns: RegExp[],
): string {
  const withoutTitle = trimTitleBlock(bio, extractLastName(name));
  return trimLeadingName(trimBioChrome(withoutTitle, trimPatterns), name);
}

/** The most heading lines a page's title block sets above the name. */
const MAX_TITLE_LINES = 4;

/** A title line's longest length, as {@link isBioSubheading} on the page. */
const MAX_TITLE_LENGTH = 60;

/**
 * Strip a page's title block from a bio that keeps its paragraphs (#1617).
 *
 * Senators' biography pages open with a block of heading lines ending in the
 * member's name — "Biography / Senator / Sasha Renée Pérez", "about
 * california state senator / Bob J. Archuleta" — and then the prose. On one
 * line that was four words before the surname, past what
 * {@link trimLeadingName} reaches; as paragraphs it is unmistakable.
 *
 * The block is stripped only when it ends in a line that is the name and
 * nothing else: short, naming the surname, and with no word in lower case.
 * Prose names its subject and then a verb ("State Senator Melissa Hurtado
 * is…"), so a tagline above prose — Hurtado's, Stern's, Hopkins's — has no
 * such line after it, and stays.
 */
export function trimTitleBlock(bio: string, surname: string): string {
  if (!surname) return bio;
  const paragraphs = bio.split('\n\n');
  const nameAt = paragraphs
    .slice(0, MAX_TITLE_LINES + 1)
    .findIndex((p) => isNameLine(p, surname));
  if (nameAt === -1 || nameAt === paragraphs.length - 1) return bio;
  const above = paragraphs.slice(0, nameAt);
  if (!above.every(isTitleLine)) return bio;
  return paragraphs.slice(nameAt + 1).join('\n\n');
}

function isTitleLine(paragraph: string): boolean {
  return paragraph.length <= MAX_TITLE_LENGTH && !/[.!?:;,)]$/.test(paragraph);
}

function isNameLine(paragraph: string, surname: string): boolean {
  return (
    paragraph.length <= MAX_TITLE_LENGTH &&
    paragraph.toLowerCase().includes(surname.toLowerCase()) &&
    !/(?:^|\s)\p{Ll}/u.test(paragraph)
  );
}

@Injectable()
export class RepresentativesSyncService {
  private readonly logger = new Logger(RepresentativesSyncService.name, {
    timestamp: true,
  });

  /**
   * One place where the metrics observer reaches a tracker, rather than a
   * fifth argument on each call below. `Parameters<typeof repSyncTracker>`
   * keeps the compile-time phase check — passing another data type's phase
   * name is still a type error.
   */
  private repTracker(
    phase: Parameters<typeof repSyncTracker>[1],
    total: number,
    summaryArgs?: Record<string, string | number>,
  ): ReturnType<typeof repSyncTracker> {
    return repSyncTracker(this.logger, phase, total, summaryArgs, this.metrics);
  }

  constructor(
    private readonly db: DbService,
    @Optional() private readonly bioGenerator?: BioGeneratorService,
    @Optional()
    private readonly committeeSummaryGenerator?: CommitteeSummaryGeneratorService,
    @Optional()
    private readonly legislativeCommitteeLinker?: LegislativeCommitteeLinkerService,
    @Optional()
    private readonly legislativeCommitteeDescriptions?: LegislativeCommitteeDescriptionGeneratorService,
    @Optional()
    private readonly entityActivitySummaries?: EntityActivitySummaryGeneratorService,
    /**
     * Where item outcomes go (M1, `docs/plans/ingestion-resource-lanes.md`
     * §2). Optional and last: several specs construct this service by hand,
     * and a sync must run identically with no metrics bound.
     */
    @Optional()
    @Inject(METRICS_OBSERVER)
    private readonly metrics?: MetricsObserver,
    /** Absent (or a queue disabled): that generator runs in this process (S4). */
    @Optional() private readonly childQueues?: ChildJobQueues,
    /** Read for an operator's cancel while the run waits on its outputs. */
    @Optional() private readonly pipelineJobs?: PipelineJobService,
    /** Cleared once the AI phases have written to representatives (#1545). */
    @Optional() private readonly cacheService?: RegionCacheService,
  ) {}

  async sync(
    provider: RepresentativesProvider,
    maxReps: number | undefined,
    regionId: string | undefined,
    pluginContext: RepresentativesPluginContext,
    upsertByExternalId: UpsertByExternalId,
    deriveDistrictFromExternalId: (externalId: string) => string | undefined,
    pipelineJobId?: string,
  ): Promise<{ processed: number; created: number; updated: number }> {
    const lane = this.laneDeps(pipelineJobId);
    const resolvedRegionId = requireSyncRegion(
      regionId ?? provider.getName?.(),
      'representatives',
    );

    // ─── Phase 1/6 — discover ──────────────────────────────────────
    const discoverTracker = this.repTracker('discover', 1, {
      region: resolvedRegionId,
    });
    // Pass the cap INTO the fetch (#1387). Slicing afterwards would trim
    // the rows we keep without preventing a single HTTP request, and the
    // requests are the cost: a 5-rep smoke test used to make 120 detail
    // plus 80 secondary fetches against two government sites.
    // Qualified before anything matches on them — the upsert, the bio
    // copy-back, the claims — so two regions minting the same id (every
    // county's District 1) keep separate rows (#1641).
    const reps = withRegionQualifiedIds(
      resolvedRegionId,
      await provider.fetchRepresentatives(maxReps),
    );
    discoverTracker.item({
      name: 'representatives provider',
      externalId: null,
      outcomeLabel: `${reps.length} representative(s) discovered`,
      outcome: 'updated',
    });
    discoverTracker.complete();

    // Chamber attribution happens at fetch time in
    // DeclarativeRegionPlugin.fetchRepresentatives — each rep is stamped
    // with the source's `category` (Assembly / Senate / Board of
    // Supervisors / …) before it leaves the plugin. The old
    // `applyChamberFallback` here relied on `instanceof
    // DeclarativeRegionPlugin` which silently failed across worker
    // bundles, leaving chamber undefined and causing Prisma to reject
    // every upsert. Removed in the #745 code review.
    for (const r of reps) {
      this.normalizeRep(r, pluginContext);
    }
    await this.dropUnknownSourceVersions(reps);

    // ─── Phase 2/6 — extract_and_upsert ────────────────────────────
    // Pre-fetch existing externalIds so the per-item line can report
    // accurate created-vs-updated outcomes. Skip when there's nothing
    // to look up.
    const existingRepIds = new Set<string>(
      reps.length === 0
        ? []
        : (
            await this.db.representative.findMany({
              where: { externalId: { in: reps.map((r) => r.externalId) } },
              select: { externalId: true },
            })
          ).map((r: { externalId: string }) => r.externalId),
    );
    const extractTracker = this.repTracker('extract_and_upsert', reps.length, {
      region: resolvedRegionId,
    });
    const result = await upsertByExternalId(
      reps,
      (ids) =>
        this.db.representative.findMany({
          where: { externalId: { in: ids } },
          select: { externalId: true },
        }),
      (items): unknown[] =>
        items.map((rep) => {
          const lastName = extractLastName(rep.name);
          const district = this.sanitizeDistrict(
            rep,
            deriveDistrictFromExternalId,
          );
          const isNew = !existingRepIds.has(rep.externalId);
          extractTracker.item({
            name: rep.name,
            externalId: rep.externalId,
            outcomeLabel: `${isNew ? 'created' : 'updated'} (chamber=${rep.chamber ?? 'unknown'}, district=${district})`,
            outcome: isNew ? 'created' : 'updated',
          });
          return this.db.representative.upsert({
            where: { externalId: rep.externalId },
            update: {
              regionId: resolvedRegionId,
              name: rep.name,
              lastName,
              chamber: rep.chamber,
              district,
              party: rep.party,
              photoUrl: rep.photoUrl ?? undefined,
              contactInfo: (rep.contactInfo as object | null) ?? undefined,
              committees: (rep.committees as object[] | null) ?? undefined,
              committeesSummary: rep.committeesSummary ?? undefined,
              bio: rep.bio ?? undefined,
              bioSource: rep.bioSource ?? undefined,
              bioClaims: (rep.bioClaims as object[] | null) ?? undefined,
              // A scraped bio carries NO AI attribution (#1391). Explicit nulls,
              // because Prisma reads `undefined` as "leave alone" — which is why
              // the previous attribution survived, leaving a row that claimed
              // nemotron produced text copied verbatim from a government page.
              // #1281 made attribution structural so an output could not be
              // unattributable; this stops it becoming MISattributable, which is
              // worse.
              //
              // Spread, and only when the scrape actually produced a bio: a sync
              // that found none must leave the existing bio and its attribution
              // entirely alone.
              ...clearedAiAttribution(rep),
              // The page this sync read the rep from (Phase B §2). Left alone
              // when no detail page was fetched — a capped smoke test, a
              // declined archive — since the stored pointer still names the
              // bytes the stored bio and committees came from.
              sourceVersion: archivedPage(rep),
            },
            create: {
              externalId: rep.externalId,
              regionId: resolvedRegionId,
              name: rep.name,
              lastName,
              chamber: rep.chamber,
              district,
              party: rep.party,
              photoUrl: rep.photoUrl,
              contactInfo: rep.contactInfo as object | undefined,
              committees: rep.committees as object[] | undefined,
              committeesSummary: rep.committeesSummary,
              bio: rep.bio,
              bioSource: rep.bioSource,
              bioClaims: rep.bioClaims as object[] | undefined,
              sourceVersion: archivedPage(rep),
            },
          });
        }),
      'representatives:',
    );
    extractTracker.complete();

    // A scraped bio replaces an AI one, so the AI one's claims must stop being
    // current (#1391). `clearedAiAttribution` above clears the row's own
    // columns; the shared `claims` table is a separate write and was left
    // behind, so 22 claims for the two reps scraped on 2026-10-20 still
    // attested to deleted text — including an invented spouse named for a
    // private individual and a school-board seat that does not exist.
    await this.supersedeClaimsForScrapedBios(reps);

    // ─── Phase 3/6 — detail_crawl ──────────────────────────────────
    // Detail-page crawling for committees/contact info happens inside
    // the DeclarativeRegionPlugin.fetchRepresentatives call above —
    // it's not a separate orchestrator step in the current pipeline.
    // Phase fires as a marker so the operator sees all 6 phases.
    const detailCrawlTracker = this.repTracker('detail_crawl', 0, {
      region: resolvedRegionId,
      note: 'inlined into fetchRepresentatives at plugin layer',
    });
    detailCrawlTracker.complete();

    // ─── Phase 4/6 — bio_generation ────────────────────────────────
    const bioTargets = await this.generateBios(
      reps,
      pluginContext.regionName,
      resolvedRegionId,
      maxReps,
      lane,
    );
    await this.clearCachedRepresentatives(bioTargets);

    // ─── Phase 5/6 — summaries ─────────────────────────────────────
    const summaryTargets = await this.runSummaries(
      resolvedRegionId,
      maxReps,
      lane,
    );
    await this.clearCachedRepresentatives(summaryTargets);

    // ─── Phase 6/6 — prune_stale ───────────────────────────────────
    // Stale-rep pruning isn't currently wired (reps don't go inactive
    // by data-source absence the way bills do — they leave office in
    // discrete elections). Marker for parity with bills' 6-phase
    // shape; tracked for actual implementation under #816 / #770
    // alongside the rep↔committee FK work.
    const pruneTracker = this.repTracker('prune_stale', 0, {
      region: resolvedRegionId,
      note: 'not-yet-implemented',
    });
    pruneTracker.complete();

    return result;
  }

  /**
   * Keep only archived-page ids that exist. The upserts run in one batch
   * transaction, and a `connect` to a missing row (P2025) would roll back the
   * whole roster to attribute one rep — so a missing id is dropped, and
   * logged, before any write. One query.
   */
  private async dropUnknownSourceVersions(
    reps: Representative[],
  ): Promise<void> {
    const ids = [
      ...new Set(
        reps.flatMap((r) => (r.sourceVersionId ? [r.sourceVersionId] : [])),
      ),
    ];
    if (ids.length === 0) return;
    const found = new Set(
      (
        await this.db.sourceVersion.findMany({
          where: { id: { in: ids } },
          select: { id: true },
        })
      ).map((row: { id: string }) => row.id),
    );
    const unknown = reps.filter(
      (r) => r.sourceVersionId && !found.has(r.sourceVersionId),
    );
    for (const r of unknown) r.sourceVersionId = undefined;
    if (unknown.length > 0) {
      this.logger.warn(
        `${unknown.length} representative(s) named an archived page that does ` +
          `not exist; left unattributed rather than fail the roster write`,
      );
    }
  }

  /**
   * Phase 4/6 (S4): every rep in scope whose AI bio is stale on some axis
   * becomes one `representative-bio` job, and the phase counts each outcome.
   * Bios current under the live prompt, weights, input and settings are
   * skipped in bulk — before Phase B a bio was written once and never again.
   */
  private async generateBios(
    reps: Representative[],
    regionName: string | undefined,
    regionId: string,
    maxReps: number | undefined,
    lane: OutputLaneDeps,
  ): Promise<number> {
    const generator = this.bioGenerator;
    const stale = generator
      ? await this.selectSafely('bio', () =>
          generator.selectStale(
            regionName,
            // Scoped to this region (#1394): unscoped would hand another
            // region's reps this sync's jurisdiction.
            generator.resolveScope(regionId, reps),
            maxReps,
          ),
        )
      : EMPTY_SELECTION;
    const tracker = this.repTracker('bio_generation', stale.pending.length, {
      region: regionId,
    });
    tracker.skippedInBulk(stale.current, 'bio_current');
    const result = await (generator
      ? runOutputLane<OutputTarget, RepresentativeBioJobData>(lane, tracker, {
          queueName: REPRESENTATIVE_BIO_QUEUE,
          work: 'bio',
          targets: stale.pending,
          jobData: (target) => ({ representativeId: target.id, regionName }),
          runInline: (job) =>
            generator.generateOne(job.representativeId, job.regionName),
        })
      : NO_LANE);
    // Not "complete" after an abort: the abort line is the phase's last word.
    if (!result.aborted) tracker.complete();
    return generator ? stale.pending.length : 0;
  }

  /**
   * The cached representative lists and county boards, cleared after an AI
   * phase that had representatives to work on (#1545). Its outputs are
   * written row by row, on the worker's queues, after the roster's upsert
   * cleared the cache, so without this a new bio waited out the cache's
   * lifetime (4 hours in production). Once per phase, not per row.
   *
   * Keyed to the phase's targets, not its outputs counted as written: a
   * vacant seat's decline clears the last member's bio and counts as
   * skipped, and jobs still running when a lane aborts write uncounted.
   * Either would leave a stale row served. A clear that removes nothing
   * costs one key scan.
   *
   * A failure is logged, not thrown: the outputs are written, and the cache
   * expires on its own.
   *
   * @param targets - Rows the phase set out to write, on representatives
   */
  private async clearCachedRepresentatives(targets: number): Promise<void> {
    if (targets === 0 || !this.cacheService) return;
    try {
      await this.cacheService.invalidateCache('representatives:');
    } catch (error) {
      this.logger.warn(
        `Could not clear the cached representatives: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Phase 5/6 — every AI pass after the bios (S4): committee summaries,
   * committee descriptions and activity summaries, each on its own queue.
   *
   * The stale rows are selected first, so the phase's total is the work it
   * will do and the current outputs are counted as skipped; then the three
   * lanes run together — the GPU lane decides what runs on the model, and a
   * lane that waits on another for no reason is the serialisation Phase B
   * removes. On the 2026-10-26 baseline this phase was 6 of the job's 10
   * minutes, 84 of its 87 LLM calls regenerating activity summaries nothing
   * had changed.
   */
  private async runSummaries(
    regionId: string,
    maxReps: number | undefined,
    lane: OutputLaneDeps,
  ): Promise<number> {
    // This region's committees, not the state's for every county (#1596).
    const scope = await this.committeeScope(regionId);
    // Before the descriptions are selected: it creates the committees they
    // describe.
    await this.linkCommittees(scope);
    const [summaries, descriptions, activity] = await Promise.all([
      this.selectCommitteeSummaries(regionId, maxReps),
      this.selectCommitteeDescriptions(maxReps, scope),
      this.selectActivitySummaries(scope),
    ]);
    const tracker = this.repTracker(
      'summaries',
      summaries.pending.length +
        descriptions.pending.length +
        activity.pending.length,
      { region: regionId },
    );
    tracker.skippedInBulk(summaries.current, 'committee_summary_current');
    tracker.skippedInBulk(
      descriptions.current,
      'committee_description_current',
    );
    tracker.skippedInBulk(activity.current, 'activity_summary_current');

    const [summarised, described, activityLane] = await Promise.all([
      this.summariseCommittees(lane, tracker, summaries.pending),
      this.describeCommittees(lane, tracker, descriptions.pending),
      this.summariseActivity(lane, tracker, activity.pending),
    ]);
    this.reportActivity(activity, activityLane.written);
    if (![summarised, described, activityLane].some((r) => r.aborted)) {
      tracker.complete();
    }
    // The rows that could have changed on a representative: committee
    // summaries, and activity summaries (some a committee's, which only
    // costs a clear). Committee descriptions are on committees, not cached.
    return summaries.pending.length + activity.pending.length;
  }

  /**
   * The chambers this region's reps sit in, read after the roster is
   * written so a first sync sees its own reps. One distinct-chamber query.
   */
  private async committeeScope(regionId: string): Promise<CommitteeScope> {
    const rows = await this.db.representative.findMany({
      where: { regionId, deletedAt: null },
      select: { chamber: true },
      distinct: ['chamber'],
    });
    return { regionId, chambers: rows.map((r) => r.chamber) };
  }

  private async linkCommittees(scope: CommitteeScope): Promise<void> {
    if (!this.legislativeCommitteeLinker) return;
    try {
      await this.legislativeCommitteeLinker.linkAll(scope);
    } catch (error) {
      this.logger.warn(
        `Legislative committee linker failed: ${(error as Error).message}`,
      );
    }
  }

  private selectCommitteeSummaries(
    regionId: string,
    maxReps: number | undefined,
  ): Promise<Selection<OutputTarget>> {
    const generator = this.committeeSummaryGenerator;
    if (!generator) return Promise.resolve(EMPTY_SELECTION);
    return this.selectSafely('committee summary', () =>
      generator.selectStale(regionId, maxReps),
    );
  }

  private selectCommitteeDescriptions(
    maxReps: number | undefined,
    scope: CommitteeScope,
  ): Promise<Selection<OutputTarget>> {
    const generator = this.legislativeCommitteeDescriptions;
    if (!generator) return Promise.resolve(EMPTY_SELECTION);
    return this.selectSafely('committee description', () =>
      generator.selectStale(maxReps, scope),
    );
  }

  private selectActivitySummaries(
    scope: CommitteeScope,
  ): Promise<Selection<ActivityTarget>> {
    const generator = this.entityActivitySummaries;
    if (!generator) return Promise.resolve(EMPTY_SELECTION);
    return this.selectSafely('activity summary', () =>
      generator.selectStale(undefined, scope),
    );
  }

  private summariseCommittees(
    lane: OutputLaneDeps,
    tracker: RepTracker,
    targets: readonly OutputTarget[],
  ): Promise<LaneResult> {
    const generator = this.committeeSummaryGenerator;
    if (!generator) return Promise.resolve(NO_LANE);
    return runOutputLane<OutputTarget, CommitteeSummaryJobData>(lane, tracker, {
      queueName: COMMITTEE_SUMMARY_QUEUE,
      work: 'committee-summary',
      targets,
      jobData: (target) => ({ representativeId: target.id }),
      runInline: (job) => generator.generateOne(job.representativeId),
    });
  }

  private describeCommittees(
    lane: OutputLaneDeps,
    tracker: RepTracker,
    targets: readonly OutputTarget[],
  ): Promise<LaneResult> {
    const generator = this.legislativeCommitteeDescriptions;
    if (!generator) return Promise.resolve(NO_LANE);
    return runOutputLane<OutputTarget, CommitteeDescriptionJobData>(
      lane,
      tracker,
      {
        queueName: COMMITTEE_DESCRIPTION_QUEUE,
        work: 'committee-description',
        targets,
        jobData: (target) => ({ committeeId: target.id }),
        runInline: (job) => generator.generateOne(job.committeeId),
      },
    );
  }

  /**
   * Activity summaries — which once ran only from a hand-invoked
   * script (#665) and had never run at all. They summarise the
   * `legislative_actions` ALREADY stored, not any arriving in the same run;
   * fine for a 90-day window, and stated so it is not mistaken for a
   * freshness bug.
   */
  private summariseActivity(
    lane: OutputLaneDeps,
    tracker: RepTracker,
    targets: readonly ActivityTarget[],
  ): Promise<LaneResult> {
    const generator = this.entityActivitySummaries;
    if (!generator) return Promise.resolve(NO_LANE);
    return runOutputLane<ActivityTarget, ActivitySummaryJobData>(
      lane,
      tracker,
      {
        queueName: ACTIVITY_SUMMARY_QUEUE,
        work: 'activity-summary',
        targets,
        jobData: (target) => ({
          entityType: target.entityType,
          entityId: target.id,
        }),
        runInline: (job) => generator.generateOne(job.entityType, job.entityId),
      },
    );
  }

  /**
   * Worded to separate "no entity had activity in the window" from "this
   * never ran": the window closes ~2026-11-10 for the current corpus (actions
   * stop 2026-08-12, default window 90 days), after which the honest answer
   * is zero and the two are indistinguishable without this line.
   */
  private reportActivity(
    activity: Selection<ActivityTarget>,
    written: number,
  ): void {
    if (!this.entityActivitySummaries) return;
    const inWindow = activity.pending.length + activity.current;
    this.logger.log(
      `Activity summaries: ${written} written, ${activity.current} current` +
        (inWindow === 0
          ? ' — no entity had legislative actions inside the window'
          : ''),
    );
  }

  /**
   * A generator's stale selection, or nothing — logged — when it cannot be
   * made: a roster sync that worked must not be reported as failed because a
   * summary pass did not.
   */
  private async selectSafely<T extends OutputTarget>(
    work: string,
    select: () => Promise<Selection<T>>,
  ): Promise<Selection<T>> {
    try {
      return await select();
    } catch (error) {
      this.logger.warn(
        `${work} selection failed (sync continues): ${(error as Error).message}`,
      );
      return EMPTY_SELECTION;
    }
  }

  private laneDeps(pipelineJobId: string | undefined): OutputLaneDeps {
    return {
      childQueues: this.childQueues,
      logger: this.logger,
      isCancelled: cancellationOf(
        this.pipelineJobs,
        pipelineJobId,
        this.logger,
      ),
    };
  }

  /**
   * Stop a rep's stored claims being current once its bio is scraped (#1391).
   *
   * `recordClaims` with an empty claim list supersedes and writes nothing:
   * the incoming signature differs from a non-empty stored one, so the
   * existing rows are closed, and the insert is skipped on `rows.length === 0`.
   * That is the primitive, so this does not reimplement superseding.
   *
   * Superseded rather than deleted, for the reason the writer gives — the
   * record of what we asserted last run is the point of a bi-temporal table.
   *
   * `sourceText`/`sourceTextHash` are null because representative bios cite
   * structured fields, which is what {@link ClaimRecordInput} documents them
   * as null for; with no claims to verify, nothing reads them.
   */
  private async supersedeClaimsForScrapedBios(
    reps: Representative[],
  ): Promise<void> {
    const scraped = reps.filter((r) => r.bio && r.bioSource === 'scraped');
    if (scraped.length === 0) return;

    const rows = await this.db.representative.findMany({
      where: { externalId: { in: scraped.map((r) => r.externalId) } },
      select: { id: true, externalId: true },
    });

    // No matching rows means nothing to supersede — and no reason to issue a
    // grouped query over an empty id list.
    if (rows.length === 0) return;

    // One grouped query rather than a count per rep. It also makes the log
    // honest: the previous line reported `rows.length` — every scraped rep
    // found — as though all of them had been superseded.
    const counts = await this.db.claim.groupBy({
      by: ['subjectId'],
      where: {
        subjectType: 'representative',
        subjectId: { in: rows.map((row) => row.id) },
        validUntil: null,
      },
      _count: { _all: true },
    });
    const currentByRep = new Map(
      counts.map((group) => [group.subjectId, group._count._all]),
    );

    let supersededClaims = 0;
    let supersededReps = 0;
    for (const row of rows) {
      const current = currentByRep.get(row.id) ?? 0;
      // Nothing stored means nothing to supersede, and `recordClaims` would
      // no-op anyway — skipping avoids taking its per-subject advisory lock.
      if (current === 0) continue;

      await recordClaims(this.db, {
        subjectType: 'representative',
        subjectId: row.id,
        claims: [],
        sourceText: null,
        sourceTextHash: null,
      });
      supersededClaims += current;
      supersededReps += 1;
    }

    if (supersededReps > 0) {
      this.logger.log(
        `Superseded ${supersededClaims} AI bio claim(s) across ` +
          `${supersededReps} rep(s) whose bio is now scraped`,
      );
    }
  }

  /**
   * Pick the best district value for a representative. Prefer the
   * scraped numeric district, fall back to deriving from the externalId
   * (e.g. trailing digits in the slug), keep the raw value otherwise.
   * Plugin-agnostic — the derive function is passed in so this service
   * doesn't have to import from `region.service.ts` directly.
   */
  private sanitizeDistrict(
    rep: Representative,
    deriveDistrictFromExternalId: (externalId: string) => string | undefined,
  ): string {
    const raw = (rep.district ?? '').trim();
    if (/^\d+$/.test(raw)) return String(Number.parseInt(raw, 10));
    const derived = deriveDistrictFromExternalId(rep.externalId);
    if (derived !== undefined) {
      this.logger.warn(
        `Sanitized district for ${rep.name} (${rep.externalId}): scraped value "${raw}" is not numeric, using externalId-derived "${derived}"`,
      );
      return derived;
    }
    if (raw) {
      this.logger.warn(
        `Non-numeric district "${raw}" for ${rep.name} (${rep.externalId}) and no numeric suffix to fall back on; keeping raw value`,
      );
    }
    return raw;
  }

  private normalizeRep(
    r: Representative,
    pluginContext: RepresentativesPluginContext,
  ): void {
    if (pluginContext.normalizeDistrict) {
      r.externalId = stripLeadingZerosFromExternalId(r.externalId);
    }
    // Trim page chrome BEFORE validating, so the junk check judges what we
    // will actually store. A bio that is only chrome then fails the length
    // floor below and is discarded, which is the correct outcome.
    if (r.bio) {
      r.bio = cleanScrapedBio(r.bio, r.name, pluginContext.bioTrimPatterns);
    }
    if (r.bio && !isLikelyValidBio(r.bio, pluginContext.bioNoisePatterns)) {
      this.logger.warn(
        `Discarding junk bio for ${r.externalId} (${r.bio.length} chars): ${r.bio.slice(0, 60)}…`,
      );
      r.bio = undefined;
      r.bioSource = undefined;
    }
    if (r.bio && !r.bioSource) {
      r.bioSource = 'scraped';
    }
  }
}
