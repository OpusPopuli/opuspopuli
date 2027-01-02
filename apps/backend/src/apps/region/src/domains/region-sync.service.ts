import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import {
  type IHostRateLimiter,
  MemoryHostRateLimiter,
  METRICS_OBSERVER,
  type MetricsObserver,
  PipelineMetric,
} from '@opuspopuli/common';
import { DEFAULT_HOST_RATE, HOST_RATE_LIMITER } from './region.tokens';
import { ConfigService } from '@nestjs/config';
import {
  DataType,
  SyncDepth,
  SyncResult,
  PluginRegistryService,
  DeclarativeRegionPlugin,
  collectSourceFailures,
  describeSourceFailure,
  type IPipelineService,
  type IRegionPlugin,
  type RegisteredPlugin,
} from '@opuspopuli/region-provider';
import {
  batchTransaction,
  extractJsonObjectSlice,
  isReadableSource,
  type ArchiveIngestOptions,
  type Proposition,
  type Meeting,
  type Representative,
  type CampaignFinanceResult,
  type ElectionDate,
  type MinutesWithActions,
  type ILLMProvider,
  type DataSourceConfig,
  type DeclarativeRegionConfig,
  type Bill,
  type BillVotePosition,
} from '@opuspopuli/common';
import {
  PromptClientService,
  type LifecycleStageInput,
} from '@opuspopuli/prompt-client';
import { BioGeneratorService } from './bio-generator.service';
import { PropositionsSyncService } from './propositions-sync.service';
import { MeetingsSyncService } from './meetings-sync.service';
import { RepresentativesSyncService } from './representatives-sync.service';
import { CampaignFinanceSyncService } from './campaign-finance-sync.service';
import {
  BillsPubinfoSyncService,
  type BillsBulkProvider,
} from './bills-pubinfo-sync.service';
import { CivicsSyncService } from './civics-sync.service';
import { CountyThresholdSyncService } from './county-threshold-sync.service';
import { ElectionCalendarSyncService } from './election-calendar-sync.service';
import { CountyStatisticsSyncService } from './county-statistics-sync.service';
import {
  RegionPluginService,
  type RegionPluginRow,
} from './region-plugin.service';
import { CommitteeSummaryGeneratorService } from './committee-summary-generator.service';
import { PropositionAnalysisService } from './proposition-analysis.service';
import { PropositionFinanceLinkerService } from './proposition-finance-linker.service';
import { LegislativeCommitteeLinkerService } from './legislative-committee-linker.service';
import { LegislativeActionLinkerService } from './legislative-action-linker.service';
import { LegislativeCommitteeService } from './legislative-committee.service';
import { LegislativeCommitteeDescriptionGeneratorService } from './legislative-committee-description-generator.service';
import {
  htmlToReadableText,
  networkLaneConcurrency,
  PromptTooLargeError,
} from '@opuspopuli/common';
import {
  fetchBytesWithRetry,
  fetchTextWithRetry,
  type FetchedBytes,
  type FetchTextOptions,
} from './resilient-fetch';
import { crawlInScope, type CivicsCrawl } from './civics-crawl';
import { shortError } from './short-error';
import { DbService, Prisma } from '@opuspopuli/relationaldb-provider';
import {
  BILL_LIFECYCLE_SELECT,
  lifecycleFlags,
  refreshBillLifecycleFlags,
  writeBillLifecycleFields,
  type BillLifecycleRow,
  type LifecycleWriteResult,
} from './bill-lifecycle-writer';
import { isDeadStageId, statusSaysDead } from './bill-lifecycle';
import { RegionInfoModel, DataTypeGQL } from './models/region-info.model';
import { RegionCacheService } from './region-cache.service';
import { DATA_SOURCES_CACHE } from './data-sources-query.service';
import { deriveDistrictFromExternalId } from './region.service';
import {
  billSyncTracker,
  type SyncPhaseTracker,
  type BillSyncPhase,
} from './sync-phase-logger';
import { readPositiveInt } from './config-helpers';
import { rowProvenance } from './row-provenance';
import {
  failedResult,
  notWired,
  typesForFailedBuild,
  type SyncedDataType,
} from './sync-failure-reporting';

/**
 * Parse "AB 96" out of the externalId "202520260AB96" (CA leginfo format)
 * so per-item log lines can show the operator-readable bill number even
 * before the page content has been fetched / parsed. Returns null when
 * the pattern doesn't match — the per-item line falls back to "--".
 */
/**
 * Pull the plain-language reading out of a CivicText-shaped JSONB blob
 * ({ verbatim, plainLanguage }). Empty string when the field is missing
 * or malformed — callers decide whether to substitute a fallback. Used
 * to build per-region taxonomy inputs for the bill-status-summary
 * prompt (#823).
 */
function extractPlainLanguage(field: unknown): string {
  if (!field || typeof field !== 'object') return '';
  const plain = (field as Record<string, unknown>)['plainLanguage'];
  return typeof plain === 'string' ? plain : '';
}

function billNumberFromExternalId(
  externalId: string | undefined,
): string | null {
  if (!externalId) return null;
  // Trailing alphabetic measure code (AB, SB, ACA, SCR, AJR, SJR, ...)
  // + trailing decimal number. Anchored to end so we don't accidentally
  // match the session-year digits.
  const m = externalId.match(/([A-Z]{1,4})(\d+)$/);
  if (!m) return null;
  return `${m[1]} ${m[2]}`;
}

/**
 * Distinct outcomes of a single votes_only page extraction (#889). Kept
 * granular so the phase summary reports the real distribution rather than
 * the previous blanket "no bill shell yet".
 */
type VotesOutcome =
  | 'votes-upserted'
  | 'no-bill-id'
  | 'shell-missing'
  | 'providers-unavailable'
  | 'fetch-failed'
  | 'no-votes-on-page'
  // Split out from a blanket 'extraction-failed' (#894) so the phase summary
  // distinguishes truncation (empty/unparseable — raise BILL_VOTES_MAX_TOKENS)
  // from genuine post-parse errors.
  | 'extraction-empty'
  | 'extraction-unparseable'
  | 'extraction-failed';

interface VotesExtractionResult {
  outcome: VotesOutcome;
  /** Number of per-member vote rows upserted; 0 for every non-success outcome. */
  count: number;
}

/**
 * Maps each votes outcome onto its phase-tracker counter bucket. Success →
 * 'updated'; genuine failures (providers down, fetch/extraction errors) →
 * 'error'; benign no-ops (missing shell, no votes on page, unparseable URL)
 * → 'skipped'. The outcome string itself is also passed as an extraCounter
 * so the summary breaks the total down by reason.
 */
const VOTES_OUTCOME_TRACKING: Record<
  VotesOutcome,
  { counter: 'updated' | 'skipped' | 'error' }
> = {
  'votes-upserted': { counter: 'updated' },
  'no-bill-id': { counter: 'skipped' },
  'shell-missing': { counter: 'skipped' },
  'no-votes-on-page': { counter: 'skipped' },
  'providers-unavailable': { counter: 'error' },
  'fetch-failed': { counter: 'error' },
  'extraction-empty': { counter: 'error' },
  'extraction-unparseable': { counter: 'error' },
  'extraction-failed': { counter: 'error' },
};

/** One chamber-level roll-call record in a bill-votes-extraction response. */
interface RollCallRecord {
  chamber?: string;
  date?: string;
  motionText?: string;
  yesCount?: number;
  noCount?: number;
  members?: Array<{ name?: string; position?: string; party?: string }>;
}

/** Raw shape emitted by the bill-votes-extraction prompt (chamber roll-call). */
interface RollCallExtraction {
  skip?: boolean;
  votes?: RollCallRecord[];
}

/**
 * Outcome of enriching a single bill (summarize phase).
 *
 * `tooLarge` and `truncated` are #1429's: the bill was refused before the
 * call because it cannot fit the context window, or the model read only part
 * of it. Neither writes a summary, because a summary counts as current for its
 * `sourceVersion` once stored, and a fluent summary of half a bill is the
 * failure this platform most needs not to publish.
 */
export type EnrichmentOutcome =
  | 'enriched'
  | 'skipped'
  | 'failed'
  | 'tooLarge'
  | 'truncated';

/** Bills per outcome over one enrichment run. */
type EnrichmentCounts = Record<EnrichmentOutcome, number>;

/** Outcomes recorded as a failed attempt without asking whether the model is up. */
const WAITS_WITHOUT_CHECK: ReadonlySet<EnrichmentOutcome> = new Set([
  'skipped',
  'tooLarge',
  'truncated',
]);

function emptyEnrichmentCounts(): EnrichmentCounts {
  return { enriched: 0, skipped: 0, failed: 0, tooLarge: 0, truncated: 0 };
}

const VALID_VOTE_POSITIONS: ReadonlySet<string> = new Set<BillVotePosition>([
  'yes',
  'no',
  'abstain',
  'absent',
  'excused',
  'no_vote',
]);

/**
 * Coerce a raw LLM position string to a valid BillVotePosition, or null when
 * unrecognized (so the member row is dropped, never fabricated).
 */
function normalizeVotePosition(
  raw: string | undefined,
): BillVotePosition | null {
  if (!raw) return null;
  const v = raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  return VALID_VOTE_POSITIONS.has(v) ? (v as BillVotePosition) : null;
}

/** The stage_backfill phase line for one bill's outcome. */
function backfillItem(
  bill: { billNumber: string; externalId: string },
  stageId: string,
  outcome: LifecycleWriteResult | 'failed',
) {
  const id = { name: bill.billNumber, externalId: bill.externalId };
  if (outcome === 'written') {
    return {
      ...id,
      outcomeLabel: `stage=${stageId}`,
      outcome: 'updated' as const,
    };
  }
  return {
    ...id,
    outcomeLabel: `skipped: ${outcome}`,
    outcome: outcome === 'failed' ? ('error' as const) : ('skipped' as const),
    reason: outcome,
  };
}

const BILL_PRUNE_MAX_FRACTION = 0.02;

/** A session is in prune scope only when this sync saw at least this share of it. */
const BILL_PRUNE_MIN_COVERAGE = 0.5;

/**
 * …and at least this many of its bills. Without it, two stray links into a
 * four-bill special session are "half covered", and the other two are
 * deleted with their votes. A session this small is never pruned; keeping a
 * delisted bill is the recoverable error.
 */
const BILL_PRUNE_MIN_SEEN = 10;

/**
 * Prune skip and refusal reasons that alerts read, so their series exist at
 * zero from boot (see `primePruneSeries`). `max-bills-set` and
 * `no-discovered-ids` are deliberate or empty runs and alert on nothing.
 */
const ALERTED_PRUNE_REASONS = [
  'deletion-guard',
  'source-returned-nothing',
  'unidentified-status-urls',
  'no-covered-sessions',
] as const;

/** How many kept bills a refused prune names in its ERROR line. */
const REFUSAL_SAMPLE = 20;

/** What bills discovery (phase 1) found, and whether it can be trusted. */
interface BillDiscovery {
  statusUrls: Array<{ url: string; ds: DataSourceConfig }>;
  votesUrls: Array<{ url: string; ds: DataSourceConfig }>;
  /** Every bill id seen, from status and votes URLs — the prune's input. */
  externalIds: Set<string>;
  /** Set when discovery missed something, which makes any prune unsafe. */
  incompleteReason?: string;
}

/** The `bill_id` query parameter, or undefined — silently, unlike the service's logging wrapper. */
function parseBillId(url: string): string | undefined {
  try {
    return new URL(url).searchParams.get('bill_id') ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The most bills one prune may delete: 2% of the bills in scope, never fewer
 * than 10 (owner decision, 2026-10-22, `docs/plans/F2-bill-prune-scope.md`).
 *
 * The fraction catches a broken discovery pass on a large corpus — 100 of
 * California's 5,019. The floor keeps a small region usable: 2% of 60 bills
 * is one, which would refuse every ordinary prune.
 */
export function billPruneLimit(inScopeCount: number): number {
  return Math.max(Math.floor(inScopeCount * BILL_PRUNE_MAX_FRACTION), 10);
}

/** Whether a sync that saw `seen` of a session's `stored` bills covered it. */
export function isSessionCovered(seen: number, stored: number): boolean {
  return (
    seen >= BILL_PRUNE_MIN_SEEN &&
    stored > 0 &&
    seen / stored >= BILL_PRUNE_MIN_COVERAGE
  );
}

/** Why the prune must not run at all, or undefined when it may. */
function pruneSkipReason(
  discovery: Pick<BillDiscovery, 'externalIds' | 'incompleteReason'>,
  maxBills: number | undefined,
): string | undefined {
  if (discovery.externalIds.size === 0) return 'no-discovered-ids';
  // A bounded slug, not prose: it reaches the `reason` label, and anything
  // off `boundedReason`'s shape is replaced there.
  if (maxBills != null) return 'max-bills-set';
  return discovery.incompleteReason;
}

/**
 * Reduce a committee name to its core policy area for fuzzy matching. The LLM
 * extracts verbose page strings ("Assembly Committee on Appropriations",
 * "Committee on Public Safety") while legislative_committees stores short
 * canonical names ("Appropriations", "Public Safety"), so an exact match linked
 * almost nothing (#908). Strips chamber/qualifier words + the "committee (on)"
 * boilerplate and collapses whitespace. Applied to BOTH sides so the comparison
 * is symmetric; returns '' when a name is only boilerplate (never aliased).
 */
export function normalizeCommitteeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(
      /\b(assembly|senate|joint|select|standing|legislative|subcommittee|committee|on)\b/g,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Map the enrich-single-bill result onto a phase tracker outcome shape.
 * Lifted to a named helper so the call site avoids two nested ternaries
 * (one for label, one for counter bucket) — sonarjs/no-nested-conditional
 * trips on the inline form.
 */
function describeEnrichmentResult(
  outcome: EnrichmentOutcome,
  tokensUsed: number,
): {
  outcomeLabel: string;
  outcome: 'created' | 'updated' | 'skipped' | 'error';
  /** #1429's two outcomes, counted on their own in the phase-complete line. */
  reason?: 'too-large' | 'truncated';
} {
  if (outcome === 'enriched') {
    return {
      outcomeLabel: `enriched (${tokensUsed} tokens)`,
      outcome: 'updated',
    };
  }
  if (outcome === 'skipped') {
    return { outcomeLabel: 'skipped: no fullTextUrl', outcome: 'skipped' };
  }
  if (outcome === 'tooLarge') {
    return {
      outcomeLabel: 'skipped: too large for the context window',
      outcome: 'skipped',
      reason: 'too-large',
    };
  }
  // An error, so it counts toward the phase's consecutive-failure abort. That
  // is intended: the pre-flight refuses every bill it expects not to fit, so
  // a run of truncations means its estimate is wrong for this model's
  // tokenizer, and stopping is better than paying a discarded prefill per bill.
  if (outcome === 'truncated') {
    return {
      outcomeLabel: 'failed: model read only part of the bill',
      outcome: 'error',
      reason: 'truncated',
    };
  }
  return { outcomeLabel: 'failed', outcome: 'error' };
}

// ─── Type aliases (sync-local, not exported) ─────────────────────────────────

type ExternalIdRecord = { externalId: string };

/** Compiled lifecycle stage pattern used for bill status resolution. */
interface StagePattern {
  stageId: string;
  regex: RegExp;
}

/** Minimal Bill row shape needed by the inner sync-loop skip checks.
 *  Loaded once per region via `loadBillSkipMetadata` to avoid N+1 reads. */
interface BillSkipRecord {
  id: string;
  externalId: string;
  sourcePublishedAt: Date | null;
  lastAction: string | null;
  lastActionDate: Date | null;
  needsStatusRecheck: boolean;
}

/** Region plugin row shape returned by list/lookup queries. */
/**
 * Minimal interface for data fetching used by sync methods.
 * Satisfied by both RegionProviderService and IRegionPlugin.
 */
interface DataFetcher {
  fetchPropositions(pipelineJobId?: string): Promise<Proposition[]>;
  fetchMeetings(pipelineJobId?: string): Promise<Meeting[]>;
  fetchRepresentatives(limit?: number): Promise<Representative[]>;
  fetchCampaignFinance?(
    onBatch?: (items: Record<string, unknown>[]) => Promise<void>,
    pipelineJobId?: string,
  ): Promise<CampaignFinanceResult>;
  fetchMeetingMinutes?(): Promise<MinutesWithActions[]>;
  fetchElectionDates?(pipelineJobId?: string): Promise<ElectionDate[]>;
  getRegionInfo?(): { fipsCode?: string; stateCode?: string };
  fetchBillsBulk?: BillsBulkProvider['fetchBillsBulk'];
  getName?(): string;
  getDataSources?(dataType?: DataType): DataSourceConfig[];
}

/**
 * Shape we expect from the bill-analysis LLM response. Everything is
 * optional at the runtime boundary — the LLM may drop fields, and the
 * `skip` sentinel short-circuits the rest. Stored verbatim in
 * `Bill.aiSummary` as JSONB. Consumers (ranking pipeline #743, briefing
 * UI #744) read via the typed GraphQL field added in #741.
 *
 * Post-#823 this is the inner shape of `summary` on the merged
 * bill-status-summary response — preserved byte-for-byte so existing
 * consumers (bill-relevance-explanation #745, briefing UI) keep working
 * without coordinated changes.
 */
interface BillAiSummaryShape {
  plainEnglishSummary?: string;
  topics?: string[];
  whoItAffects?: string[];
  fiscalImpact?: { level?: string; summary?: string };
  stakeholderImpact?: string;
  /** LLM sentinel: input was blank / garbled / not a bill. */
  skip?: boolean;
}

/**
 * Shape we expect from the merged bill-status-summary LLM response. The
 * `summary` block is structurally identical to {@link BillAiSummaryShape}
 * so the JSONB written to `bills.aiSummary` stays drop-in compatible with
 * existing consumers. The `status` block carries the LLM-classified stage
 * id (validated at runtime against the region's civics_blocks taxonomy).
 * See opuspopuli#823.
 *
 * The template also asks for `raw`, `lastActionDate` and
 * `lastActionSnippet`; none is read any more (owner decision 2026-10-22 —
 * the status page is the only source of those columns), so they are not
 * typed here. Dropping them from the prompt-service template is a
 * prompt-service change, tracked in the ingestion-lanes plan §5.1.
 */
interface BillStatusSummaryShape {
  status?: {
    /** A stage id from the region's lifecycleStages, or "unknown". */
    stage?: string;
  };
  summary?: BillAiSummaryShape;
  /** LLM sentinel: input was blank / garbled / not a bill. */
  skip?: boolean;
}

/**
 * Subset of Bill columns required by the enrichment loop. Derived from
 * the Prisma model so the type stays in sync with the schema — adding
 * a new column to Bill doesn't quietly break the candidate fetch.
 */
/** Days after its last action that an inactive bill stays hot (D1). */
const DEFAULT_COLD_AFTER_DAYS = 180;

/**
 * Summaries written per export sync (D5). The ~2,200 hot bills whose summary
 * predates prompt hashes are regenerated over several syncs, not one.
 */
const SUMMARY_CAP_PER_SYNC = 200;

/**
 * Days a bill whose summary attempt produced nothing waits before it is tried
 * again. Without the wait, the same bills (budget bills of up to 2M characters
 * that time out, or return no JSON) led every sync and tripped the
 * five-failure abort before any other bill was reached (bills-phase-b.md, UAT
 * run 2). Every attempt that ends without a summary waits, while the model
 * is reachable: a bill with no text would otherwise take a place in the cap
 * every sync, and a failure the code cannot classify (a page fetch refused
 * every time, a write that fails for one bill) would lead every sync the same
 * way. A failure while the model is down is the outage's, not the bill's, so
 * it does not wait.
 */
const SUMMARY_RETRY_AFTER_DAYS = 7;

/** Not failed, or failed long enough ago to try again. */
function summaryRetryDue(today: Date): Prisma.BillWhereInput {
  const retryBefore = new Date(
    today.getTime() - SUMMARY_RETRY_AFTER_DAYS * 86_400_000,
  );
  return {
    OR: [
      { aiSummaryFailedAt: null },
      { aiSummaryFailedAt: { lt: retryBefore } },
    ],
  };
}

/** The summary template; its live hash is what a stored summary must match. */
const BILL_SUMMARY_TEMPLATE = 'bill-status-summary';

/**
 * What a current summary must have been written under (K6): the live
 * template hash, the live model build when known, and the bills whose
 * summary describes an older version of their text.
 */
interface LiveSummaryInputs {
  promptHash: string;
  modelDigest?: string;
  staleVersionIds: string[];
  /**
   * False while the template came from the local fallback: bills with no
   * summary are still written, but none is refreshed against a copy that
   * may have drifted.
   */
  refresh: boolean;
  /** Hot cut-off and clock, the same for the query and the candidates. */
  coldBefore: Date;
  today: Date;
}

/** Last action on or after this, an inactive bill that is not dead is hot. */
function coldCutoff(today: Date, coldAfterDays: number): Date {
  return new Date(today.getTime() - coldAfterDays * 86_400_000);
}

/**
 * Hot bills needing a summary (K6, D5): none yet, or one written under
 * another prompt template, another model build, or an older version of the
 * bill's text. A summary with no prompt hash predates attribution and counts
 * as another template. The `{skip: true}` sentinel is regenerated only for a
 * new version: under the same text it would only skip again. Hot means
 * active, or not dead with a last action inside `coldAfterDays`
 * (`bills-phase-b.md`, D1/D2).
 */
function hotSummaryCandidates(
  regionId: string,
  live: LiveSummaryInputs,
): Prisma.BillWhereInput {
  const stale: Prisma.BillWhereInput[] = [
    { aiSummary: { equals: Prisma.DbNull } },
  ];
  if (live.refresh) stale.push(...staleSummaries(live));
  return {
    regionId,
    OR: [
      { isActive: true },
      { isDead: false, lastActionDate: { gte: live.coldBefore } },
    ],
    AND: [summaryRetryDue(live.today), { OR: stale }],
  };
}

/** Summaries written under another template, model build or version. */
function staleSummaries(live: LiveSummaryInputs): Prisma.BillWhereInput[] {
  const writtenUnder: Prisma.BillWhereInput[] = [
    { aiSummaryPromptHash: null },
    { aiSummaryPromptHash: { not: live.promptHash } },
  ];
  if (live.modelDigest) {
    writtenUnder.push(
      { aiSummaryLlmDigest: null },
      { aiSummaryLlmDigest: { not: live.modelDigest } },
    );
  }
  return [
    { id: { in: live.staleVersionIds } },
    {
      // The whole value, not a `skip` path: a path filter is NULL on a
      // summary without the key, and NOT NULL excludes every summary.
      NOT: { aiSummary: { equals: { skip: true } } },
      OR: writtenUnder,
    },
  ];
}

type BillEnrichmentCandidate = Prisma.BillGetPayload<{
  select: {
    id: true;
    regionId: true;
    billNumber: true;
    sessionYear: true;
    title: true;
    subject: true;
    status: true;
    authorName: true;
    fiscalImpact: true;
    fullTextUrl: true;
    currentStageId: true;
    // The lifecycle inputs the summary write does not touch: it needs them
    // to recompute isDead/isActive alongside the ones it does (F4).
    lastAction: true;
    lastActionDate: true;
    // Where the status came from and the stored flags: without them the
    // writer would re-read every status by the regex rules, flattening
    // official rows and flipping legacy ones (bills-phase-b.md, B8).
    statusSource: true;
    isDead: true;
    isActive: true;
    // An official bill's text is read from the export mirror, by this id.
    externalId: true;
  };
}>;

/**
 * The columns the summary path reads, for the batch and for one bill (D7).
 * Typed by the candidate, so a field added to one and not the other fails
 * to compile.
 */
const BILL_ENRICHMENT_SELECT: Record<keyof BillEnrichmentCandidate, true> = {
  id: true,
  regionId: true,
  billNumber: true,
  sessionYear: true,
  title: true,
  subject: true,
  status: true,
  authorName: true,
  fiscalImpact: true,
  fullTextUrl: true,
  currentStageId: true,
  lastAction: true,
  lastActionDate: true,
  statusSource: true,
  isDead: true,
  isActive: true,
  externalId: true,
};

/**
 * RegionSyncService — owns all data-synchronisation logic extracted from
 * the monolithic RegionDomainService (issue DEBT-030). Implements
 * OnModuleInit / OnModuleDestroy so it can perform plugin loading and
 * cache teardown just as the original class did.
 */
/**
 * Whether a sync reaches county plugins: at COUNTY or ALL depth, or when it
 * is scoped to one region. A county's own cron jobs name the county and
 * carry no depth, so they arrive as STATE; scoping lets them through, and
 * the county query finds nothing when the scope names a state (#1638).
 */
function includesCounties(depth: string, scopedRegionId?: string): boolean {
  return (
    depth === SyncDepth.COUNTY ||
    depth === SyncDepth.ALL ||
    scopedRegionId !== undefined
  );
}

/** The enabled county plugins, optionally just one — shared by sync and S2's type list. */
function enabledCountiesWhere(scopedRegionId?: string) {
  return scopedRegionId
    ? { name: scopedRegionId, parentRegionId: { not: null }, enabled: true }
    : { parentRegionId: { not: null }, enabled: true };
}

/** One data type's sync, as `syncDataTypeFrom` dispatches it. */
type SyncHandler = () => Promise<{
  processed: number;
  created: number;
  updated: number;
  skipped?: number;
}>;

@Injectable()
export class RegionSyncService implements OnModuleDestroy {
  private readonly logger = new Logger(RegionSyncService.name, {
    timestamp: true,
  });

  /**
   * One place where the metrics observer reaches a tracker, rather than a
   * fifth argument on each call below. `Parameters<typeof billSyncTracker>`
   * keeps the compile-time phase check — passing another data type's phase
   * name is still a type error.
   */
  private billTracker(
    phase: Parameters<typeof billSyncTracker>[1],
    total: number,
    summaryArgs?: Record<string, string | number>,
  ): ReturnType<typeof billSyncTracker> {
    return billSyncTracker(
      this.logger,
      phase,
      total,
      summaryArgs,
      this.metrics,
    );
  }

  constructor(
    private readonly regionPluginService: RegionPluginService,
    private readonly pluginRegistry: PluginRegistryService,
    private readonly db: DbService,
    private readonly cacheService: RegionCacheService,
    @Optional()
    @Inject('SCRAPING_PIPELINE')
    private readonly pipeline?: IPipelineService,
    @Optional() private readonly bioGenerator?: BioGeneratorService,
    @Optional()
    private readonly committeeSummaryGenerator?: CommitteeSummaryGeneratorService,
    @Optional()
    private readonly propositionAnalysis?: PropositionAnalysisService,
    @Optional()
    private readonly propositionFinanceLinker?: PropositionFinanceLinkerService,
    @Optional()
    private readonly legislativeCommitteeLinker?: LegislativeCommitteeLinkerService,
    @Optional()
    private readonly legislativeCommittees?: LegislativeCommitteeService,
    @Optional()
    private readonly legislativeCommitteeDescriptions?: LegislativeCommitteeDescriptionGeneratorService,
    @Optional()
    private readonly countyThresholds?: CountyThresholdSyncService,
    @Optional()
    private readonly legislativeActionLinker?: LegislativeActionLinkerService,
    @Optional() private readonly promptClient?: PromptClientService,
    @Optional()
    @Inject('LLM_ANALYSIS_PROVIDER')
    private readonly llm?: ILLMProvider,
    // Bounded-context services (#828). Optional so existing test modules
    // that build `RegionSyncService` standalone don't have to register
    // every extracted service — they can stub the small public surface
    // they actually exercise.
    @Optional()
    private readonly propositionsSyncService?: PropositionsSyncService,
    @Optional()
    private readonly meetingsSyncService?: MeetingsSyncService,
    @Optional()
    private readonly representativesSyncService?: RepresentativesSyncService,
    @Optional()
    private readonly campaignFinanceSyncService?: CampaignFinanceSyncService,
    @Optional()
    private readonly civicsSyncService?: CivicsSyncService,
    // Optional so existing standalone test modules (which don't register
    // ConfigService) resolve `undefined` → readPositiveInt returns the
    // fallback, preserving default behavior with no test-module changes.
    @Optional() private readonly config?: ConfigService,
    /**
     * Where item outcomes go (M1, `docs/plans/ingestion-resource-lanes.md`
     * §2). Optional and last: several specs construct this service by hand,
     * and a sync must run identically with no metrics bound.
     */
    @Optional()
    @Inject(METRICS_OBSERVER)
    private readonly metrics?: MetricsObserver,
    /**
     * The shared per-host rate limiter (S1). Optional so a test module need
     * not bind one; without it the bills path still throttles, through a
     * process-local limiter at the default rate.
     */
    @Optional()
    @Inject(HOST_RATE_LIMITER)
    hostRateLimiter?: IHostRateLimiter,
    /** Bills from a published export (`bills-phase-b.md`, D9). Last, for the hand-built specs. */
    @Optional()
    private readonly billsPubinfoSync?: BillsPubinfoSyncService,
    /** The election calendar (#1496). After the bills, for the hand-built specs. */
    @Optional()
    private readonly electionCalendar?: ElectionCalendarSyncService,
    /** County figures (#1485). Last, for the hand-built specs. */
    @Optional()
    private readonly countyStatistics?: CountyStatisticsSyncService,
  ) {
    this.hostRateLimiter =
      hostRateLimiter ?? new MemoryHostRateLimiter(DEFAULT_HOST_RATE);
    // Assigned in the constructor body, not as field initializers: `config`
    // is a same-class parameter property, which TS assigns only once the
    // body runs — a field initializer reading `this.config` fails with
    // TS2729 (used-before-init). (bio-generator can use field initializers
    // because its `config` comes from a base class via super(), which
    // completes before subclass field initializers run.)
    this.billEnrichmentConcurrency = readPositiveInt(
      this.config,
      'BILL_ENRICHMENT_CONCURRENCY',
      1,
    );
    this.billEnrichmentTimeoutMs = readPositiveInt(
      this.config,
      'BILL_ENRICHMENT_REQUEST_TIMEOUT_MS',
      120_000,
    );
    this.billVotesConcurrency = readPositiveInt(
      this.config,
      'BILL_VOTES_CONCURRENCY',
      1,
    );
    this.billVotesMaxTokens = readPositiveInt(
      this.config,
      'BILL_VOTES_MAX_TOKENS',
      8000,
    );
    this.billVotesRequestTimeoutMs = readPositiveInt(
      this.config,
      'BILL_VOTES_REQUEST_TIMEOUT_MS',
      150_000,
    );
    this.primePruneSeries();
  }

  /**
   * Create the prune's alerting series at zero, at boot (F2).
   *
   * prom-client exports a labelled counter only after its first increment,
   * and that first scrape already carries the full value — which
   * `increase()` cannot see, because a series born above zero has no prior
   * sample to rise from. Prod runs bills syncs rarely and by hand, so the
   * first refusal or deletion after a restart is usually the ONLY one, and
   * without this neither `SyncPruneRefused` nor `SyncBulkDeletion` would ever
   * fire for it.
   */
  private primePruneSeries(): void {
    try {
      this.metrics?.increment(PipelineMetric.RowsDeletedTotal, 0, {
        data_type: 'bills',
      });
      for (const reason of ALERTED_PRUNE_REASONS) {
        this.metrics?.increment(PipelineMetric.ItemsTotal, 0, {
          data_type: 'bills',
          phase: 'prune_stale',
          outcome: 'skipped',
          reason,
        });
      }
    } catch {
      // Measurement never takes down what it measures; the observer warns.
    }
  }

  // Bill-enrichment throughput knobs (#889 follow-up). Defaults reproduce
  // the prior serial, provider-default-timeout behavior when unset.
  //  - BILL_ENRICHMENT_CONCURRENCY: bills enriched in parallel per batch.
  //    Only helps if the Ollama server also accepts parallel requests
  //    (OLLAMA_NUM_PARALLEL ≥ this); otherwise calls queue server-side.
  //  - BILL_ENRICHMENT_REQUEST_TIMEOUT_MS: per-bill LLM timeout. The
  //    provider default is too short for the node's largest full-text
  //    bills (~4.4% aborted); a generous cap converts those to successes.
  /** Every bills fetch waits here, per host (S1). */
  private readonly hostRateLimiter: IHostRateLimiter;
  private readonly billEnrichmentConcurrency: number;
  private readonly billEnrichmentTimeoutMs: number;
  // Votes-phase (Phase 3, votes_only) throughput knob (#892). Mirrors
  // BILL_ENRICHMENT_CONCURRENCY: bills whose votes pages are fetched +
  // LLM-extracted in parallel per batch. Only helps if the Ollama server
  // also accepts parallel requests (OLLAMA_NUM_PARALLEL ≥ this); otherwise
  // calls queue server-side. Default 1 reproduces the prior serial loop.
  private readonly billVotesConcurrency: number;
  // Max output tokens for votes extraction (#894). A large roll-call
  // (an 80-member chamber × multiple motions) serializes to a votes JSON
  // that overran the prior 4000-token cap → truncated mid-object →
  // unparseable → ~33% of bills silently lost their votes. Default 8000
  // clears typical CA roll-calls; a per-source DataSourceConfig.llmMaxTokens
  // still overrides when set.
  private readonly billVotesMaxTokens: number;
  // Per-bill LLM request timeout for votes extraction (#897). The #894 bump to
  // 8000 output tokens made large roll-calls take ~100s at ~80 tok/s, which
  // overran the provider's 60s default → ~82% of bills timed out. Default
  // 150000 leaves headroom (8000 tok / ~80 tps ≈ 100s); a per-source
  // DataSourceConfig.llmRequestTimeoutMs still overrides when set.
  private readonly billVotesRequestTimeoutMs: number;

  async onModuleDestroy(): Promise<void> {
    await this.cacheService.destroy();
  }

  /**
   * Test-time compatibility shim. Plugin bootstrap moved to
   * RegionPluginService.onModuleInit (#828 Step 6); Nest invokes it
   * directly in production. The legacy spec calls `service.onModuleInit()`
   * to bootstrap the test instance, so we keep a delegate here that
   * forwards to the plugin service. Will be removed in Step 9 when the
   * test file is split.
   */
  async onModuleInit(): Promise<void> {
    return this.regionPluginService.onModuleInit();
  }

  /**
   * Plugin lifecycle (#828 Step 6) moved to RegionPluginService. The
   * remaining methods on RegionSyncService that touch plugin state read
   * via the `regionService` getter on the plugin service, and the public
   * plugin admin surface is exposed via thin delegates below so the
   * existing RegionDomainService → RegionSyncService → ... call chain
   * keeps working unchanged.
   */
  private get regionService() {
    return this.regionPluginService.getRegionService();
  }

  /** Delegate — see RegionPluginService.refreshActiveLocalPlugin (#828 Step 6). */
  async refreshActiveLocalPlugin(force = false): Promise<void> {
    return this.regionPluginService.refreshActiveLocalPlugin(force);
  }

  // Plugin lifecycle methods moved to RegionPluginService below this point.
  // Originally: resolveApiKeysFromVault, onModuleInit, fetchLocalPluginConfigs,
  // reloadActiveLocalPlugin, initFederalPlugin, initLocalPlugins,
  // createFallbackPlugin, syncRegionConfigs. The block they used to occupy
  // (~220 LOC) is now in region-plugin.service.ts.

  // ─── Plugin state / admin reads ──────────────────────────────────────────────

  getRegionInfo(): RegionInfoModel {
    const info = this.regionService.getRegionInfo();
    const supportedTypes = this.regionService.getSupportedDataTypes();

    return {
      id: info.id,
      name: info.name,
      description: info.description,
      timezone: info.timezone,
      dataSourceUrls: info.dataSourceUrls,
      supportedDataTypes: supportedTypes.map(
        (t) => t as unknown as DataTypeGQL,
      ),
    };
  }

  /** Delegate — see RegionPluginService.listRegionPlugins. */
  async listRegionPlugins(): Promise<RegionPluginRow[]> {
    return this.regionPluginService.listRegionPlugins();
  }

  /** Delegate — see RegionPluginService.getPluginDataSourceConfigs. */
  async getPluginDataSourceConfigs(): Promise<
    Array<{ regionId: string; sources: DataSourceConfig[] }>
  > {
    return this.regionPluginService.getPluginDataSourceConfigs();
  }

  /** Delegate — see RegionPluginService.getRegionPluginByFipsCode. */
  async getRegionPluginByFipsCode(
    fipsCode: string,
  ): Promise<RegionPluginRow | null> {
    return this.regionPluginService.getRegionPluginByFipsCode(fipsCode);
  }

  /** Delegate — see RegionPluginService.setRegionPluginEnabled. */
  async setRegionPluginEnabled(
    name: string,
    enabled: boolean,
    cascade = false,
  ): Promise<RegionPluginRow> {
    return this.regionPluginService.setRegionPluginEnabled(
      name,
      enabled,
      cascade,
    );
  }

  /** Delegate — see RegionPluginService.invalidateManifest. */
  async invalidateManifest(
    regionId: string,
    sourceUrl: string,
  ): Promise<number> {
    return this.regionPluginService.invalidateManifest(regionId, sourceUrl);
  }

  // ─── Sync orchestration ───────────────────────────────────────────────────────

  async syncAll(
    dataTypes?: string[],
    maxReps?: number,
    maxBills?: number,
    depth: string = SyncDepth.STATE,
    scopedRegionId?: string,
    pipelineJobId?: string,
    forceStatusRecheck?: boolean,
    archiveOptions?: ArchiveIngestOptions,
  ): Promise<SyncResult[]> {
    // Re-read enabled plugins from the DB before every sync. The hot-swap
    // on `setRegionPluginEnabled` only fires in the *region service* process;
    // the region-worker has its own Nest instance with its own in-memory
    // registry that would otherwise drift after an admin toggle, causing
    // syncs for newly-enabled plugins to silently process 0 data types.
    await this.refreshActiveLocalPlugin();

    const limits = [
      maxReps != null ? `maxReps=${maxReps}` : null,
      maxBills != null ? `maxBills=${maxBills}` : null,
      depth !== SyncDepth.STATE ? `depth=${depth}` : null,
      scopedRegionId ? `regionId=${scopedRegionId}` : null,
      forceStatusRecheck ? 'forceStatusRecheck=true' : null,
    ].filter(Boolean);
    const limitsStr = limits.length ? ` (${limits.join(', ')})` : '';
    this.logger.log(
      dataTypes
        ? `Starting data sync for: ${dataTypes.join(', ')}${limitsStr}`
        : `Starting full data sync${limitsStr}`,
    );
    const results: SyncResult[] = [];

    for (const registered of this.statePluginsFor(depth, scopedRegionId)) {
      results.push(
        ...(await this.runPluginSync(
          registered.instance,
          registered.name,
          dataTypes,
          maxReps,
          maxBills,
          pipelineJobId,
          forceStatusRecheck,
          archiveOptions,
        )),
      );
    }

    if (includesCounties(depth, scopedRegionId)) {
      results.push(
        ...(await this.syncCountyPlugins(
          dataTypes,
          maxReps,
          maxBills,
          scopedRegionId,
          pipelineJobId,
          forceStatusRecheck,
          archiveOptions,
        )),
      );
    }

    this.logger.log(`Sync complete. Processed ${results.length} data type(s).`);
    // The sources pages show when each source was last read (#1600).
    await this.cacheService.invalidateCache(DATA_SOURCES_CACHE);
    return results;
  }

  /**
   * The data types `syncAll` would sync for this scope — the list a
   * fanned-out request becomes one job per (S2,
   * `docs/plans/S2-per-type-sync-jobs.md`). Selects plugins exactly as
   * `syncAll` does — see `statePluginsFor` and `includesCounties`. Never
   * includes `boundaries`, which `syncAll` never runs.
   */
  async syncableDataTypes(
    depth: string = SyncDepth.STATE,
    scopedRegionId?: string,
  ): Promise<string[]> {
    await this.refreshActiveLocalPlugin();
    const state = this.statePluginsFor(depth, scopedRegionId).flatMap((p) =>
      p.instance.getSupportedDataTypes(),
    );
    const county = includesCounties(depth, scopedRegionId)
      ? await this.countyDataTypes(scopedRegionId)
      : [];
    return [...new Set([...state, ...county])];
  }

  /**
   * The registered state plugins (federal included) a sync at `depth` runs,
   * scoped. Never a county: the registry holds counties too, and taking all
   * of it made a STATE sync scrape every county and an ALL sync scrape each
   * county twice (#1638). Counties are synced by `syncCountyPlugins`.
   */
  private statePluginsFor(
    depth: string,
    scopedRegionId?: string,
  ): RegisteredPlugin[] {
    if (depth === SyncDepth.COUNTY) return [];
    return this.pluginRegistry
      .getStatePlugins()
      .filter((p) => !scopedRegionId || p.name === scopedRegionId);
  }

  /** Types the enabled county plugins' configs declare, scoped. */
  private async countyDataTypes(scopedRegionId?: string): Promise<string[]> {
    const counties = await this.db.regionPlugin.findMany({
      where: enabledCountiesWhere(scopedRegionId),
      select: { config: true },
    });
    return counties.flatMap(({ config }) =>
      ((config as unknown as DeclarativeRegionConfig | null)?.dataSources ?? [])
        // A source declared unavailable is not synced (#1600).
        .filter(isReadableSource)
        .map((source) => source.dataType),
    );
  }

  private async runPluginSync(
    instance: IRegionPlugin,
    name: string,
    dataTypes?: string[],
    maxReps?: number,
    maxBills?: number,
    pipelineJobId?: string,
    forceStatusRecheck?: boolean,
    archiveOptions?: ArchiveIngestOptions,
  ): Promise<SyncResult[]> {
    const supported = instance.getSupportedDataTypes();
    const filtered = dataTypes
      ? supported.filter((dt) => dataTypes.includes(dt))
      : supported;
    const results: SyncResult[] = [];
    for (const dataType of filtered) {
      try {
        const result = await this.syncDataTypeFrom(
          instance,
          name,
          dataType,
          maxReps,
          maxBills,
          name,
          pipelineJobId,
          forceStatusRecheck,
          archiveOptions,
        );
        results.push(result);
      } catch (error) {
        this.logger.error(`Failed to sync ${dataType} from ${name}:`, error);
        results.push(failedResult(name, dataType, error));
      }
    }
    return [...results, ...this.skippedUnavailable(instance, name, dataTypes)];
  }

  /**
   * A result for each requested type this plugin can read no source of,
   * every one being declared unavailable (#1600). Without it, such a run
   * fetched nothing and reported an empty success, with nothing to say why.
   */
  private skippedUnavailable(
    instance: IRegionPlugin,
    name: string,
    dataTypes?: string[],
  ): SyncResult[] {
    return (instance.getUnavailableDataTypes?.() ?? [])
      .filter(({ dataType }) => !dataTypes || dataTypes.includes(dataType))
      .map(({ dataType, reason }) => {
        this.logger.log(
          `Skipped ${dataType} for ${name}: its sources are declared unavailable (${reason}).`,
        );
        return {
          regionId: name,
          dataType,
          itemsProcessed: 0,
          itemsCreated: 0,
          itemsUpdated: 0,
          itemsSkipped: 0,
          errors: [],
          syncedAt: new Date(),
          skipped: reason,
        };
      });
  }

  private async syncCountyPlugins(
    dataTypes?: string[],
    maxReps?: number,
    maxBills?: number,
    scopedRegionId?: string,
    pipelineJobId?: string,
    forceStatusRecheck?: boolean,
    archiveOptions?: ArchiveIngestOptions,
  ): Promise<SyncResult[]> {
    const where = enabledCountiesWhere(scopedRegionId);

    const countyRows = await this.db.regionPlugin.findMany({
      where,
      select: { name: true, config: true },
      orderBy: { name: 'asc' },
    });

    if (countyRows.length === 0) {
      this.logger.debug('No enabled county plugins found for sync');
      return [];
    }

    this.logger.log(`Syncing ${countyRows.length} county plugin(s)…`);
    const results: SyncResult[] = [];

    for (const row of countyRows) {
      if (!row.config) continue;
      try {
        if (!this.pipeline) {
          throw new Error(
            'ScrapingPipelineService unavailable — county sync requires a pipeline',
          );
        }
        const plugin = new DeclarativeRegionPlugin(
          row.config as unknown as DeclarativeRegionConfig,
          this.pipeline,
        );
        results.push(
          ...(await this.runPluginSync(
            plugin,
            row.name,
            dataTypes,
            maxReps,
            maxBills,
            pipelineJobId,
            forceStatusRecheck,
            archiveOptions,
          )),
        );
      } catch (error) {
        this.logger.error(
          `Failed to instantiate county plugin ${row.name}:`,
          error,
        );
        results.push(
          ...this.pluginBuildFailures(row.name, row.config, dataTypes, error),
        );
      }
    }
    return results;
  }

  /**
   * One failure per type the county would have synced (#1646). Before, every
   * build failure was filed under REPRESENTATIVES, so a county synced for
   * MEETINGS showed no meetings result at all.
   */
  private pluginBuildFailures(
    name: string,
    config: unknown,
    dataTypes: string[] | undefined,
    error: unknown,
  ): SyncResult[] {
    return typesForFailedBuild(config, dataTypes).map((dataType) =>
      failedResult(name, dataType, error),
    );
  }

  /**
   * One type from the active plugin, through the shared `RegionProviderService`
   * (the rep-sync script's path). That provider lists no sources, so a type
   * read from declared sources (bills, county thresholds and statistics)
   * throws "not wired" here; sync those through `syncAll` (#1646).
   */
  async syncDataType(dataType: DataType): Promise<SyncResult> {
    const active = this.pluginRegistry.getActiveName();
    if (!active) {
      // A made-up name would become the region its ids are qualified with,
      // so nothing it wrote would match a stored row (#1641).
      throw new Error(`Cannot sync ${dataType}: no region plugin is active`);
    }
    return this.syncDataTypeFrom(this.regionService, active, dataType);
  }

  private async syncDataTypeFrom(
    provider: DataFetcher,
    pluginName: string,
    dataType: DataType,
    maxReps?: number,
    maxBills?: number,
    regionId?: string,
    pipelineJobId?: string,
    forceStatusRecheck?: boolean,
    archiveOptions?: ArchiveIngestOptions,
  ): Promise<SyncResult> {
    this.logger.log(`Syncing ${dataType} from ${pluginName}`);
    const startTime = Date.now();
    // The region a sync qualifies its ids with and stamps on its rows. Every
    // caller syncs one named plugin; the plugin's name is its region (#1641).
    const region = regionId ?? pluginName;

    // Keyed by every synced type, no more and no fewer (#1646).
    const syncHandlers: Record<SyncedDataType, SyncHandler> = {
      [DataType.PROPOSITIONS]: () =>
        this.syncPropositions(provider, pipelineJobId, pluginName),
      [DataType.MEETINGS]: () =>
        this.syncMeetings(provider, region, pipelineJobId, archiveOptions),
      [DataType.REPRESENTATIVES]: () =>
        this.syncRepresentatives(provider, maxReps, region, pipelineJobId),
      [DataType.CAMPAIGN_FINANCE]: () =>
        this.syncCampaignFinance(provider, pipelineJobId),
      [DataType.CIVICS]: () =>
        this.syncCivics(provider, pipelineJobId, archiveOptions),
      [DataType.BILLS]: () =>
        this.syncBills(maxBills, provider, forceStatusRecheck, pipelineJobId),
      [DataType.COUNTY_THRESHOLDS]: () => this.syncCountyThresholds(provider),
      [DataType.COUNTY_STATISTICS]: () => this.syncCountyStatistics(provider),
      [DataType.ELECTION_DATES]: () =>
        this.syncElectionDates(provider, pipelineJobId),
    };

    const handler = (syncHandlers as Partial<Record<DataType, SyncHandler>>)[
      dataType
    ];
    if (!handler) {
      this.logger.warn(`No sync handler for data type: ${dataType}`);
      return {
        regionId: pluginName,
        dataType,
        itemsProcessed: 0,
        itemsCreated: 0,
        itemsUpdated: 0,
        itemsSkipped: 0,
        errors: [`No sync handler for data type: ${dataType}`],
        syncedAt: new Date(),
      };
    }
    // Sources that could not be read are errors, not a quiet zero (#1595):
    // what the others fetched is still persisted, and the job says it failed.
    const {
      value: { processed, created, updated, skipped = 0 },
      failures,
    } = await collectSourceFailures(handler);
    const errors = failures.map(describeSourceFailure);

    const duration = Date.now() - startTime;
    const skippedStr = skipped > 0 ? `, ${skipped} skipped` : '';
    const failedStr =
      errors.length > 0 ? `, ${errors.length} source(s) unreadable` : '';
    this.logger.log(
      `Synced ${dataType} from ${pluginName}: ${processed} items (${created} created, ${updated} updated${skippedStr}${failedStr}) in ${duration}ms`,
    );

    return {
      regionId: pluginName,
      dataType,
      itemsProcessed: processed,
      itemsCreated: created,
      itemsUpdated: updated,
      itemsSkipped: skipped,
      errors,
      syncedAt: new Date(),
    };
  }

  // ─── upsert helper ────────────────────────────────────────────────────────────

  private async upsertByExternalId<T extends ExternalIdRecord>(
    items: T[],
    findExisting: (externalIds: string[]) => Promise<ExternalIdRecord[]>,
    buildOps: (items: T[]) => Prisma.PrismaPromise<unknown>[],
    cachePrefix: string,
  ): Promise<{ processed: number; created: number; updated: number }> {
    if (items.length === 0) return { processed: 0, created: 0, updated: 0 };

    const externalIds = items.map((i) => i.externalId);
    const existingRecords = await findExisting(externalIds);
    const existingSet = new Set(existingRecords.map((r) => r.externalId));

    await batchTransaction(this.db, buildOps(items));
    await this.cacheService.invalidateCache(cachePrefix);

    return {
      processed: items.length,
      created: items.filter((i) => !existingSet.has(i.externalId)).length,
      updated: items.filter((i) => existingSet.has(i.externalId)).length,
    };
  }

  // ─── Per-type sync methods ────────────────────────────────────────────────────

  /**
   * Delegates to {@link PropositionsSyncService} (#828 Step 1). The
   * orchestrator owns stage-pattern construction (because the helpers
   * still live here pending the shared-helpers extraction) and passes
   * the patterns + the `upsertByExternalId` callback so the extracted
   * service stays free of the orchestrator's full surface.
   */
  private async syncPropositions(
    provider: DataFetcher = this.regionService,
    pipelineJobId?: string,
    pluginName?: string,
  ): Promise<{ processed: number; created: number; updated: number }> {
    if (!this.propositionsSyncService) {
      throw notWired('Propositions', 'PropositionsSyncService');
    }
    // The jurisdiction is half the proposition upsert key (#1164), so it has
    // to be definite. The caller already knows which plugin it is syncing —
    // `provider` may be the shared RegionProviderService, which has no
    // per-region name to give.
    const regionId = pluginName ?? provider.getName?.();
    if (!regionId) {
      throw new Error(
        'Propositions sync requires a named region plugin — cannot attribute rows to a jurisdiction',
      );
    }
    const stagePatterns = await this.buildStagePatterns(regionId);
    return this.propositionsSyncService.sync(
      provider,
      pipelineJobId,
      stagePatterns,
      this.upsertByExternalId.bind(this),
      regionId,
    );
  }

  /** Delegates to {@link PropositionsSyncService} (#828 Step 1). */
  async regeneratePropositionAnalysis(id: string): Promise<boolean> {
    if (!this.propositionsSyncService) return false;
    return this.propositionsSyncService.regenerate(id);
  }

  /**
   * Backfill proposition summaries from the Legislative Counsel's Digest
   * stored on `fullText` (#1261). Delegates to
   * {@link PropositionsSyncService}. Returns how many were written.
   *
   * Repairs rows the sync path cannot reach: a measure delisted from its
   * source is never re-extracted, so its summary can only be fixed from text
   * already in the database.
   */
  async backfillPropositionSummaries(limit?: number): Promise<number> {
    if (!this.propositionsSyncService) return 0;
    return this.propositionsSyncService.backfillSummariesFromDigest(limit);
  }

  /**
   * Enqueue force-summary jobs for existing minutes rows (#813). Delegates to
   * {@link MeetingsSyncService}. Returns the number of jobs enqueued.
   */
  async regenerateMinutesSummaries(
    body?: string,
    limit?: number,
  ): Promise<number> {
    if (!this.meetingsSyncService) return 0;
    return this.meetingsSyncService.regenerateSummaries(body, limit);
  }

  /** Delegates to {@link MeetingsSyncService} (#828 Step 2). */
  private async syncMeetings(
    provider: DataFetcher,
    region: string,
    pipelineJobId?: string,
    archiveOptions?: ArchiveIngestOptions,
  ): Promise<{ processed: number; created: number; updated: number }> {
    if (!this.meetingsSyncService) {
      throw notWired('Meetings', 'MeetingsSyncService');
    }
    return this.meetingsSyncService.sync(
      provider,
      pipelineJobId,
      this.upsertByExternalId.bind(this),
      archiveOptions,
      region,
    );
  }

  /** Delegates to {@link RepresentativesSyncService} (#828 Step 3). */
  private async syncRepresentatives(
    provider: DataFetcher = this.regionService,
    maxReps?: number,
    regionId?: string,
    pipelineJobId?: string,
  ): Promise<{ processed: number; created: number; updated: number }> {
    if (!this.representativesSyncService) {
      throw notWired('Representatives', 'RepresentativesSyncService');
    }
    return this.representativesSyncService.sync(
      provider,
      maxReps,
      regionId,
      {
        regionName: this.regionPluginService.getPluginRegionName(),
        normalizeDistrict:
          this.regionPluginService.getPluginNormalizeDistrict(),
        bioNoisePatterns: this.regionPluginService.getPluginBioNoisePatterns(),
        bioTrimPatterns: this.regionPluginService.getPluginBioTrimPatterns(),
      },
      this.upsertByExternalId.bind(this),
      deriveDistrictFromExternalId,
      pipelineJobId,
    );
  }

  /** Delegates to {@link CampaignFinanceSyncService} (#828 Step 4). */
  private async syncCampaignFinance(
    provider: DataFetcher,
    pipelineJobId?: string,
  ): Promise<{ processed: number; created: number; updated: number }> {
    if (!this.campaignFinanceSyncService) {
      throw notWired('Campaign finance', 'CampaignFinanceSyncService');
    }
    return this.campaignFinanceSyncService.sync(provider, pipelineJobId);
  }

  /** Delegates to {@link CivicsSyncService} (#828 Step 5). Shared HTTP
   *  helpers (the throttled fetch, crawlCivicsUrls) are passed in as
   *  callbacks because bills sync also uses them; the consolidation lands
   *  as a follow-up after #828 Step 7 (bills) lifts them into a shared
   *  module. */
  private async syncCivics(
    plugin: DataFetcher,
    pipelineJobId?: string,
    archiveOptions?: ArchiveIngestOptions,
  ): Promise<{
    processed: number;
    created: number;
    updated: number;
  }> {
    if (!this.civicsSyncService) {
      throw notWired('Civics', 'CivicsSyncService');
    }
    return this.civicsSyncService.sync(
      plugin,
      {
        fetchUrlBytes: (url) => this.fetchUrlBytes(url, DataType.CIVICS),
        crawlCivicsUrls: this.crawlCivicsUrls.bind(this),
      },
      // `resetWatermark` — "ignore the stored ingestion state for this run" —
      // forces civics re-extraction past its skip records (K1).
      {
        reextract: archiveOptions?.resetWatermark === true,
        pipelineJobId,
      },
    );
  }

  // ─── County thresholds sync ───────────────────────────────────────────────────

  /**
   * Per-county signature thresholds for a county initiative (#1107).
   *
   * Config-driven like every other data type: the Statement of Vote and Report
   * of Registration are declared in the region plugin, so a second state
   * supplies its own and needs no code here.
   */
  private async syncCountyThresholds(plugin: DataFetcher): Promise<{
    processed: number;
    created: number;
    updated: number;
    skipped: number;
  }> {
    if (!this.countyThresholds) {
      throw notWired('County thresholds', 'CountyThresholdSyncService');
    }
    if (!plugin?.getDataSources) {
      throw notWired('County thresholds', "the region plugin's getDataSources");
    }

    const sources = plugin.getDataSources(DataType.COUNTY_THRESHOLDS);
    if (sources.length === 0) {
      this.logger.log(
        'No county_thresholds sources configured for this region; skipping',
      );
      return { processed: 0, created: 0, updated: 0, skipped: 0 };
    }

    const stateCode = this.pluginRegistry
      .getActive()
      ?.getRegionInfo?.()?.stateCode;
    if (!stateCode) {
      throw new Error(
        'County thresholds sync needs the active region stateCode to match counties to jurisdictions',
      );
    }

    const result = await this.countyThresholds.sync(sources, stateCode);
    return { processed: result.created + result.updated, ...result };
  }

  // ─── County statistics sync ──────────────────────────────────────────────────

  /**
   * County figures from the region's `county_statistics` sources (#1485).
   * Config-driven like county thresholds: the region declares each file and
   * the metrics it holds, so a new figure needs no code here.
   */
  private async syncCountyStatistics(plugin: DataFetcher): Promise<{
    processed: number;
    created: number;
    updated: number;
    skipped: number;
  }> {
    const none = { processed: 0, created: 0, updated: 0, skipped: 0 };
    if (!this.countyStatistics) {
      throw notWired('County statistics', 'CountyStatisticsSyncService');
    }
    if (!plugin.getDataSources) {
      throw notWired('County statistics', "the region plugin's getDataSources");
    }
    const sources = plugin.getDataSources(DataType.COUNTY_STATISTICS);
    if (sources.length === 0) {
      this.logger.log(
        'No county_statistics sources configured for this region; skipping',
      );
      return none;
    }
    const result = await this.countyStatistics.sync(
      sources,
      statisticsScopeOf(
        plugin.getRegionInfo?.() ??
          this.pluginRegistry.getActive()?.getRegionInfo?.(),
      ),
    );
    return { processed: result.created + result.updated, ...result };
  }

  // ─── Election calendar sync ─────────────────────────────────────────────────

  /**
   * The elections the region's voters face, with the deadlines its calendar
   * states (#1496). Config-driven: the region declares the calendar and the
   * rules for reading it, so a second state needs no code here.
   */
  private async syncElectionDates(
    plugin: DataFetcher,
    pipelineJobId?: string,
  ): Promise<{
    processed: number;
    created: number;
    updated: number;
    skipped: number;
  }> {
    if (!this.electionCalendar) {
      throw notWired('Election calendar', 'ElectionCalendarSyncService');
    }
    if (!plugin.fetchElectionDates) {
      throw notWired(
        'Election calendar',
        "the region plugin's fetchElectionDates",
      );
    }
    // Filed under the region being synced, not the active one: a state's
    // calendar is statewide, a county's is that county's own elections.
    const scope = electionScopeOf(
      plugin.getRegionInfo?.()?.fipsCode ??
        this.pluginRegistry.getActive()?.getRegionInfo?.()?.fipsCode,
    );
    const elections = await plugin.fetchElectionDates(pipelineJobId);
    if (elections.length === 0) {
      // A calendar that lists nothing upcoming is possible; one whose pages
      // stopped reading is the likelier cause, and the job would otherwise
      // pass in silence.
      this.logger.warn(
        'Election calendar sync read no elections; check the source still reads (linkDiscovery and staticManifest)',
      );
    }
    const result = await this.electionCalendar.write(elections, scope);
    return { processed: result.created + result.updated, ...result };
  }

  // ─── Bills sync ───────────────────────────────────────────────────────────────

  /**
   * Bills from a legislature's published export (`bills-phase-b.md`, D9):
   * mirror the tables, derive the bills they touch, then move flags by date
   * (F4's refresh, which for official rows only ends a closed session's
   * active bills), then summarize hot bills from the mirrored text. No page
   * is fetched. `maxBills` caps the summaries, as it caps bills on the page
   * path; the import itself is always whole.
   */
  private async syncBillsFromExport(
    plugin: DataFetcher,
    sources: DataSourceConfig[],
    maxBills: number | undefined,
    pipelineJobId?: string,
  ): Promise<{
    processed: number;
    created: number;
    updated: number;
    skipped: number;
  }> {
    if (!this.billsPubinfoSync) {
      // A misconfigured module, not a quiet day: a warning and zero counts
      // would read as a successful sync that imported nothing.
      throw new Error(
        'Bulk bills source configured but BillsPubinfoSyncService is not registered',
      );
    }
    const regionId = plugin.getName?.() ?? 'unknown';
    const statusLifecycle =
      sources.find((s) => s.billStatusLifecycle)?.billStatusLifecycle ?? {};
    const result = await this.billsPubinfoSync.sync(plugin, {
      regionId,
      statusLifecycle,
      pipelineJobId,
    });
    await this.refreshLifecycleFlags(regionId);

    // Summaries for hot bills only, from the mirrored text (K6, D5). Cold
    // bills get theirs on first read (§5.2), not here.
    if (this.promptClient && this.llm) {
      await this.enrichBillSummaries(
        regionId,
        await this.buildStagePatterns(regionId),
        await this.buildLifecycleStageInputs(regionId),
        Math.min(SUMMARY_CAP_PER_SYNC, maxBills ?? SUMMARY_CAP_PER_SYNC),
        {
          coldAfterDays:
            sources.find((s) => s.coldAfterDays !== undefined)?.coldAfterDays ??
            DEFAULT_COLD_AFTER_DAYS,
          today: new Date(),
        },
      );
    }
    // After the refresh and summaries, so one bill that will not derive does
    // not hold them back every night; the job is still recorded failed (B7).
    if (result.deriveFailed > 0) {
      throw new Error(
        `pubinfo: ${result.deriveFailed} bills failed to derive (${result.derived} derived); they are retried next sync`,
      );
    }
    return result;
  }

  private async syncBills(
    maxBills: number | undefined,
    plugin: DataFetcher,
    forceStatusRecheck: boolean = false,
    pipelineJobId?: string,
  ): Promise<{
    processed: number;
    created: number;
    updated: number;
    skipped: number;
  }> {
    const bulkSources = (plugin?.getDataSources?.(DataType.BILLS) ?? []).filter(
      (s) => s.sourceType === 'bulk_download',
    );
    if (bulkSources.length > 0) {
      return this.syncBillsFromExport(
        plugin,
        bulkSources,
        maxBills,
        pipelineJobId,
      );
    }

    if (!this.promptClient || !this.llm) {
      throw notWired(
        'Bills',
        this.promptClient ? 'the analysis LLM' : 'PromptClientService',
      );
    }
    if (!plugin?.getDataSources) {
      throw notWired('Bills', "the region plugin's getDataSources");
    }

    const dataSources = plugin
      .getDataSources(DataType.BILLS)
      .filter((s) => s.sourceType !== 'bulk_download');
    if (dataSources.length === 0) {
      this.logger.log('No bills data sources configured for this region');
      return { processed: 0, created: 0, updated: 0, skipped: 0 };
    }

    const registeredHosts = new Set(
      plugin.getDataSources().flatMap((s) => {
        try {
          return [new URL(s.url).hostname];
        } catch {
          return [];
        }
      }),
    );

    const regionId = plugin.getName?.() ?? 'unknown';
    const repIndex = await this.buildRepNameIndex(regionId);
    const committeeIndex = await this.buildCommitteeNameIndex();
    const stagePatterns = await this.buildStagePatterns(regionId);
    const billsByExternalId = await this.loadBillSkipMetadata(regionId);

    let processed = 0;
    let created = 0;
    let updated = 0;
    let skippedTotal = 0;
    // ─── Phase 1/6 — discover ───────────────────────────────────────
    const discovery = await this.discoverAllBillUrls(
      regionId,
      dataSources,
      registeredHosts,
      maxBills,
    );
    const allStatusUrls = discovery.statusUrls;
    const allVotesUrls = discovery.votesUrls;

    // ─── Phase 2/6 — extract_and_upsert ─────────────────────────────
    const extractTracker = this.billTracker(
      'extract_and_upsert',
      allStatusUrls.length,
      { region: regionId },
    );
    for (const { url, ds } of allStatusUrls) {
      await this.processOneBillUrl(url, {
        regionId,
        ds,
        repIndex,
        committeeIndex,
        stagePatterns,
        billsByExternalId,
        forceStatusRecheck,
        tracker: extractTracker,
      });
    }
    const extractCounts = extractTracker.complete();
    processed +=
      extractCounts.created + extractCounts.updated + extractCounts.skipped;
    created += extractCounts.created;
    updated += extractCounts.updated;
    skippedTotal += extractCounts.skipped;

    // ─── Phase 3/6 — votes_only ─────────────────────────────────────
    const votesResult = await this.runVotesPhase(
      regionId,
      allVotesUrls,
      repIndex,
    );
    updated += votesResult.updated;

    // ─── Phase 4/6 — stage_backfill ────────────────────────────────
    if (stagePatterns.length > 0) {
      await this.backfillBillStageIds(regionId, stagePatterns);
    }
    await this.refreshLifecycleFlags(regionId);

    // ─── Phase 5/6 — prune_stale ───────────────────────────────────
    await this.pruneStaleBills(regionId, discovery, maxBills);

    // ─── Phase 6/6 — summarize ─────────────────────────────────────
    // Enrichment is a second pass: extraction (above) is the prerequisite,
    // but enrichment can be re-run independently when the bill-status-summary
    // prompt template version bumps (see #823, #741). Bounded by maxBills.
    //
    // Post-#823: the merged call needs the region's lifecycle taxonomy so
    // the LLM can classify the stage in-band (replacing the 92%-miss
    // deterministic pattern matcher). Built here so we pay the civics-data
    // read once per sync rather than per-bill.
    const lifecycleStages = await this.buildLifecycleStageInputs(regionId);
    await this.enrichBillSummaries(
      regionId,
      stagePatterns,
      lifecycleStages,
      maxBills,
    );

    return { processed, created, updated, skipped: skippedTotal };
  }

  /**
   * Process a single bill discovery URL: try the cheap status-only
   * re-check first, then fall through to the full LLM extraction.
   * Emits one per-item log line via the tracker.
   */
  private async processOneBillUrl(
    url: string,
    ctx: {
      regionId: string;
      ds: DataSourceConfig;
      repIndex: Map<string, { id: string; chamber: string }>;
      committeeIndex: Map<string, string>;
      stagePatterns: StagePattern[];
      billsByExternalId: Map<string, BillSkipRecord>;
      forceStatusRecheck: boolean;
      tracker: SyncPhaseTracker<BillSyncPhase>;
    },
  ): Promise<void> {
    const billId = this.safeBillIdFromUrl(url);
    const billNumber = billNumberFromExternalId(billId);

    // Status-only re-check path (#819, generalizing #689): fires for every
    // bill with a prior DB row, not just journal-flagged ones. Unchanged →
    // skip cheaply (no LLM, just an `updated_at` touch); otherwise fall
    // through to the full extract path. `forceStatusRecheck=true` bypasses
    // the cheap parse and forces LLM re-extraction.
    if (billId) {
      const recheck = await this.tryStatusOnlyRecheck(
        url,
        ctx.forceStatusRecheck,
        ctx.billsByExternalId.get(billId),
      );
      if (recheck === 'unchanged') {
        ctx.tracker.item({
          name: billNumber,
          externalId: billId,
          outcomeLabel: 'status-only matched (no LLM)',
          outcome: 'skipped',
          extraCounters: ['status-only matched'],
        });
        return;
      }
    }

    const result = await this.extractAndUpsertBillPage(
      ctx.regionId,
      url,
      ctx.ds,
      ctx.repIndex,
      ctx.committeeIndex,
      ctx.stagePatterns,
    );
    if (result === 'created') {
      ctx.tracker.item({
        name: billNumber,
        externalId: billId ?? null,
        outcomeLabel: 'created (LLM)',
        outcome: 'created',
      });
    } else if (result === 'updated') {
      ctx.tracker.item({
        name: billNumber,
        externalId: billId ?? null,
        outcomeLabel: 'updated (LLM)',
        outcome: 'updated',
      });
    } else if (result === 'skipped') {
      ctx.tracker.item({
        name: billNumber,
        externalId: billId ?? null,
        outcomeLabel: 'skipped',
        outcome: 'skipped',
      });
    } else {
      // result === 'failed'
      ctx.tracker.item({
        name: billNumber,
        externalId: billId ?? null,
        outcomeLabel: 'failed',
        outcome: 'error',
      });
    }
  }

  private async buildStagePatterns(regionId: string): Promise<StagePattern[]> {
    const civics = await this.getCivicsDataForSync(regionId);
    const patterns: StagePattern[] = [];
    for (const stage of civics?.lifecycleStages ?? []) {
      for (const raw of stage.statusStringPatterns) {
        try {
          patterns.push({ stageId: stage.id, regex: new RegExp(raw, 'i') });
        } catch {
          this.logger.warn(
            `Invalid status pattern "${raw}" for stage "${stage.id}" in ${regionId} — skipping`,
          );
        }
      }
    }
    return patterns;
  }

  /**
   * Internal helper to load civics data for bill stage pattern compilation
   * and (post-#823) for the merged bill-status-summary prompt's per-region
   * taxonomy. Reads directly from DB without caching so sync always uses
   * fresh data.
   *
   * `name` and `description` are extracted from `name.plainLanguage` and
   * `shortDescription.plainLanguage` respectively — see the CivicText
   * shape in region-query.service.ts. Both fall back to empty strings
   * when the upstream civics extraction didn't populate them.
   */
  private async getCivicsDataForSync(regionId: string): Promise<{
    lifecycleStages: Array<{
      id: string;
      name: string;
      description: string;
      statusStringPatterns: string[];
    }>;
  } | null> {
    const rows = await this.db.civicsBlock.findMany({
      where: { regionId },
      orderBy: { extractedAt: 'desc' },
    });
    if (rows.length === 0) return null;
    const lifecycleStages = new Map<
      string,
      {
        id: string;
        name: string;
        description: string;
        statusStringPatterns: string[];
      }
    >();
    for (const row of rows) {
      const rawL = row.lifecycleStages as Record<string, unknown>[] | null;
      if (!rawL) continue;
      for (const ls of rawL) {
        const id = String(ls['id'] ?? '');
        if (!id || lifecycleStages.has(id)) continue;
        lifecycleStages.set(id, {
          id,
          name: extractPlainLanguage(ls['name']),
          description: extractPlainLanguage(ls['shortDescription']),
          statusStringPatterns: Array.isArray(ls['statusStringPatterns'])
            ? (ls['statusStringPatterns'] as string[])
            : [],
        });
      }
    }
    if (lifecycleStages.size === 0) return null;
    return { lifecycleStages: Array.from(lifecycleStages.values()) };
  }

  /**
   * Build the per-region lifecycle taxonomy input the merged
   * bill-status-summary prompt expects (opuspopuli#823). The LLM picks
   * one `id` from this list (or returns `"unknown"`); the caller
   * validates the returned id against this set before writing it to
   * `bills.current_stage_id`.
   *
   * Returns `null` when the region has no civics_blocks taxonomy yet —
   * callers should skip the merged enrichment path in that case (we'd
   * have nothing to classify into). Civic data onboarding is a hard
   * prerequisite of the new path; documenting that as a setup step
   * beats silently regressing to a fixed enum.
   */
  private async buildLifecycleStageInputs(
    regionId: string,
  ): Promise<LifecycleStageInput[] | null> {
    const civics = await this.getCivicsDataForSync(regionId);
    if (!civics || civics.lifecycleStages.length === 0) return null;
    return civics.lifecycleStages.map((s) => ({
      id: s.id,
      name: s.name || s.id,
      description: s.description || `Stage ${s.id}.`,
    }));
  }

  private resolveStageFromStatus(
    status: string | null | undefined,
    stagePatterns: StagePattern[],
  ): string | null {
    if (!status || stagePatterns.length === 0) return null;
    return stagePatterns.find((p) => p.regex.test(status))?.stageId ?? null;
  }

  /**
   * Re-derive every bill's isDead/isActive against today (F4). The flags
   * move with the date — a session closing makes its unfinished bills dead —
   * and the bills that need it are exactly the ones no longer extracted,
   * because the source stopped listing them. No LLM, no fetch.
   */
  private async refreshLifecycleFlags(regionId: string): Promise<void> {
    const counts = await refreshBillLifecycleFlags(this.db, { regionId });
    this.logger.log(
      `Bills: lifecycle refresh for ${regionId}: ${counts.scanned} scanned, ` +
        `${counts.flippedDead} isDead and ${counts.flippedActive} isActive ` +
        `flag(s) changed, ${counts.changedUnderneath} left for the next sync`,
    );
  }

  /**
   * One bill's stage, derived from the status we read — so on a conflict it
   * is skipped, not re-applied (a fresher status may imply a different
   * stage), and a write failure is one failed item rather than an aborted
   * sync.
   */
  private async backfillOneStage(
    bill: BillLifecycleRow,
    stageId: string,
  ): Promise<LifecycleWriteResult | 'failed'> {
    try {
      return await writeBillLifecycleFields(
        this.db,
        bill,
        { currentStageId: stageId },
        {},
        { onConflict: 'skip' },
      );
    } catch (error) {
      this.logger.warn(
        `Bills stage_backfill: ${bill.id} not written: ${(error as Error).message}`,
      );
      return 'failed';
    }
  }

  private async backfillBillStageIds(
    regionId: string,
    stagePatterns: StagePattern[],
  ): Promise<void> {
    const unmatched = await this.db.bill.findMany({
      where: { regionId, currentStageId: null, status: { not: null } },
      select: { ...BILL_LIFECYCLE_SELECT, billNumber: true, externalId: true },
    });

    const tracker = this.billTracker('stage_backfill', unmatched.length, {
      region: regionId,
    });
    if (unmatched.length === 0) {
      tracker.complete();
      return;
    }

    const byStage = new Map<string, Array<(typeof unmatched)[number]>>();
    for (const bill of unmatched) {
      const stageId = this.resolveStageFromStatus(bill.status, stagePatterns);
      if (!stageId) {
        tracker.item({
          name: bill.billNumber,
          externalId: bill.externalId,
          outcomeLabel: 'unresolved (no pattern matched)',
          outcome: 'skipped',
        });
        continue;
      }
      if (!byStage.has(stageId)) byStage.set(stageId, []);
      byStage.get(stageId)!.push(bill);
    }

    for (const [stageId, bills] of byStage) {
      for (const bill of bills) {
        // Per bill, not one updateMany per stage: the stage feeds
        // isDead/isActive, and each bill's other inputs differ (F4).
        const outcome = await this.backfillOneStage(bill, stageId);
        tracker.item(backfillItem(bill, stageId, outcome));
      }
    }
    tracker.complete();
  }

  /**
   * Phase 1 — walk every data source's discovery index up-front, so phase 2
   * can announce a real grand total and the prune knows what was seen.
   *
   * `externalIds` is every bill id discovery found, from status AND votes
   * URLs, whatever later happens to the bill. It was "successfully processed"
   * ids until F2, so a bill whose page 503'd was deleted along with its
   * voting record, and a bill reached only through its votes page was never
   * counted as seen at all.
   */
  private async discoverAllBillUrls(
    regionId: string,
    dataSources: DataSourceConfig[],
    registeredHosts: Set<string>,
    maxBills?: number,
  ): Promise<BillDiscovery> {
    const tracker = this.billTracker('discover', dataSources.length, {
      region: regionId,
    });
    const discovery: BillDiscovery = {
      statusUrls: [],
      votesUrls: [],
      externalIds: new Set(),
    };
    for (const ds of dataSources) {
      const { statusUrls, votesUrls } = await this.discoverBillUrls(
        ds,
        registeredHosts,
        maxBills,
      );
      tracker.item({
        name: ds.url,
        externalId: null,
        outcomeLabel: `${statusUrls.length} status URL(s), ${votesUrls.length} votes-only URL(s)`,
        outcome: 'updated',
      });
      // A source that yielded nothing failed its seed fetch or lost its
      // markup — `discoverBillUrls` returns [] for both. Its bills are
      // still in the DB and would read as delisted.
      if (statusUrls.length === 0 && votesUrls.length === 0) {
        discovery.incompleteReason ??= 'source-returned-nothing';
      }
      this.recordDiscovered(discovery, ds, statusUrls, votesUrls);
    }
    tracker.complete();
    return discovery;
  }

  private recordDiscovered(
    discovery: BillDiscovery,
    ds: DataSourceConfig,
    statusUrls: string[],
    votesUrls: string[],
  ): void {
    for (const url of statusUrls) {
      discovery.statusUrls.push({ url, ds });
      const id = parseBillId(url);
      if (id) discovery.externalIds.add(id);
      // Extraction stores such a bill under an id derived from the page,
      // which this set can never contain — so it would be pruned next run.
      else discovery.incompleteReason ??= 'unidentified-status-urls';
    }
    for (const url of votesUrls) {
      discovery.votesUrls.push({ url, ds });
      const id = parseBillId(url);
      if (id) discovery.externalIds.add(id);
    }
  }

  /**
   * Delete bills the source no longer lists — and only those (F2,
   * `docs/plans/F2-bill-prune-scope.md`).
   *
   * Four limits, each closing a way this used to delete bills it should
   * have kept:
   *
   *  1. The input is every DISCOVERED id, not every successfully processed
   *     one, so a bill whose page failed this run survives.
   *  2. Nothing is pruned when discovery itself was incomplete — a source
   *     that returned nothing, or a status URL with no bill id.
   *  3. Only sessions this sync COVERED are in scope: those where the
   *     discovered ids account for at least {@link BILL_PRUNE_MIN_COVERAGE}
   *     of the stored bills. One stray id — a cross-session link, a
   *     mislabelled `sessionYear` from the LLM, a spoofed page — must not
   *     pull a whole session into scope. On the first sync after a session
   *     flip the old session is barely covered, so it is out by construction.
   *  4. A prune larger than {@link billPruneLimit} is refused outright. A
   *     broken discovery pass looks exactly like a mass delisting, and the
   *     two cannot be told apart from inside the sync.
   *
   * Deletion cascades to votes, co-authors and committee assignments, which
   * is why each limit errs toward keeping the row.
   */
  private async pruneStaleBills(
    regionId: string,
    discovery: Pick<BillDiscovery, 'externalIds' | 'incompleteReason'>,
    maxBills?: number,
  ): Promise<void> {
    const skipReason = pruneSkipReason(discovery, maxBills);
    if (skipReason) {
      // Tracker still useful so the operator sees the no-op outcome
      // rather than wondering whether the phase ran at all.
      this.skipPrune(regionId, skipReason);
      return;
    }

    const discovered = Array.from(discovery.externalIds);
    const scope = await this.coveredScope(regionId, discovered);
    if (scope.sessionYears.length === 0) {
      // Discovered, but no stored session is covered — every new bill
      // failed, or the ids are strays into sessions this sync did not walk.
      this.skipPrune(regionId, 'no-covered-sessions');
      return;
    }

    const stale = await this.db.bill.findMany({
      where: {
        regionId,
        sessionYear: { in: scope.sessionYears },
        externalId: { notIn: discovered },
      },
      select: { id: true, billNumber: true, externalId: true },
    });

    const limit = billPruneLimit(scope.inScopeCount);
    if (stale.length > limit) {
      this.refusePrune(regionId, stale, scope, limit);
      return;
    }

    const tracker = this.billTracker('prune_stale', stale.length, {
      region: regionId,
      sessions: scope.sessionYears.join(','),
      limit,
    });
    if (stale.length > 0) {
      const { count } = await this.db.bill.deleteMany({
        where: { id: { in: stale.map((b) => b.id) } },
      });
      // What was actually deleted, not what was found: a concurrent writer
      // can remove a row between the read and the delete.
      tracker.rowsDeleted(count);
      for (const bill of stale) {
        tracker.item({
          name: bill.billNumber,
          externalId: bill.externalId,
          outcomeLabel: 'removed (not seen in this sync)',
          outcome: 'updated',
        });
      }
    }
    tracker.complete();
  }

  /**
   * The sessions this sync covered, and how many stored bills they hold.
   *
   * Two grouped counts rather than a `distinct` read: Prisma applies
   * `distinct` in its engine after fetching one row per id, and the counts
   * are what the coverage rule needs anyway.
   */
  private async coveredScope(
    regionId: string,
    discovered: string[],
  ): Promise<{ sessionYears: string[]; inScopeCount: number }> {
    const seen = await this.db.bill.groupBy({
      by: ['sessionYear'],
      where: { regionId, externalId: { in: discovered } },
      _count: { _all: true },
    });
    if (seen.length === 0) return { sessionYears: [], inScopeCount: 0 };

    const stored = await this.db.bill.groupBy({
      by: ['sessionYear'],
      where: { regionId, sessionYear: { in: seen.map((g) => g.sessionYear) } },
      _count: { _all: true },
    });
    const storedBySession = new Map(
      stored.map((g) => [g.sessionYear, g._count._all]),
    );

    const sessionYears: string[] = [];
    let inScopeCount = 0;
    for (const group of seen) {
      const total = storedBySession.get(group.sessionYear) ?? 0;
      if (isSessionCovered(group._count._all, total)) {
        sessionYears.push(group.sessionYear);
        inScopeCount += total;
      } else {
        this.logger.warn(
          `Bills: session ${group.sessionYear} not pruned — this sync saw ` +
            `${group._count._all} of its ${total} stored bills`,
        );
      }
    }
    return { sessionYears, inScopeCount };
  }

  /**
   * One `skipped` item carrying the reason, so a region whose pruning is
   * disabled run after run — a source that always returns nothing — shows
   * on the dashboard and in `SyncPruneDisabled`, not only in a log line.
   */
  private skipPrune(regionId: string, reason: string): void {
    const tracker = this.billTracker('prune_stale', 1, {
      region: regionId,
      reason,
    });
    tracker.item({
      name: null,
      externalId: null,
      outcomeLabel: `prune skipped: ${reason}`,
      outcome: 'skipped',
      reason,
    });
    tracker.complete();
  }

  /**
   * Keep every row and say so loudly — once. The ERROR line names the first
   * {@link REFUSAL_SAMPLE} bills; one `skipped` item with
   * `reason="deletion-guard"` carries the refusal to the dashboard. One line
   * per kept bill would bury the ERROR under thousands of INFO lines on
   * exactly the run it matters, and skew every bills skip-rate panel.
   */
  private refusePrune(
    regionId: string,
    stale: { externalId: string }[],
    scope: { sessionYears: string[]; inScopeCount: number },
    limit: number,
  ): void {
    const { inScopeCount } = scope;
    const sample = stale
      .slice(0, REFUSAL_SAMPLE)
      .map((b) => b.externalId)
      .join(', ');
    this.logger.error(
      `Bills: prune REFUSED — it would delete ${stale.length} of ` +
        `${inScopeCount} in-scope bills, over the limit of ${limit}. ` +
        `Nothing was deleted. A discovery pass that lost a source looks ` +
        `exactly like this; check the discover phase before re-running. ` +
        `First ${Math.min(REFUSAL_SAMPLE, stale.length)}: ${sample}`,
    );
    const tracker = this.billTracker('prune_stale', 1, {
      region: regionId,
      sessions: scope.sessionYears.join(','),
      limit,
    });
    tracker.item({
      name: null,
      externalId: null,
      outcomeLabel: `refused by deletion guard: ${stale.length} bill(s) kept`,
      outcome: 'skipped',
      reason: 'deletion-guard',
    });
    tracker.complete();
  }

  /**
   * What a current summary must have been written under (K6): the hash of
   * the template a compose is served now, the model build, and the hot export
   * bills whose summary describes another version than their current one.
   * Undefined when the template cannot be read at all. From the local copy
   * while a prompt service is configured, `refresh` is false: bills with no
   * summary are still written, but none is refreshed against a copy that may
   * have drifted. (A circuit that opens mid-pass stamps the rest with the
   * local hash; they are refreshed once on the next sync, not in a loop.)
   */
  private async liveSummaryInputs(
    regionId: string,
    coldAfterDays: number,
    today: Date,
  ): Promise<LiveSummaryInputs | undefined> {
    let served: { promptHash: string; fallback: boolean };
    try {
      served = await this.promptClient!.getServedPromptHash(
        BILL_SUMMARY_TEMPLATE,
      );
    } catch (e) {
      this.logger.warn(
        `Bill enrichment: live prompt hash unavailable: ${shortError(e)}`,
      );
      return undefined;
    }
    const coldBefore = coldCutoff(today, coldAfterDays);
    if (served.fallback) {
      return {
        promptHash: served.promptHash,
        staleVersionIds: [],
        refresh: false,
        coldBefore,
        today,
      };
    }
    const modelDigest = (await this.llm?.getModelDigest()) ?? undefined;
    // The current version is the lowest version_num (D17), as billTextFor
    // reads it. Hot bills only, as the candidates are, and only versions
    // with text: a bill with none would fail and wait, every week, forever.
    const stale = await this.db.$queryRaw<{ id: string }[]>`
      SELECT b.id FROM bills b
      JOIN LATERAL (
        SELECT v.external_id, v.bill_xml IS NOT NULL AS has_text
        FROM pubinfo_bill_versions v
        WHERE v.bill_id = b.external_id
        ORDER BY v.version_num ASC, v.external_id ASC LIMIT 1
      ) cur ON true
      WHERE b.region_id = ${regionId}
        AND b.status_source = 'official'
        AND jsonb_typeof(b.ai_summary) = 'object'
        AND (b.is_active OR (NOT b.is_dead AND b.last_action_date >= ${coldBefore}))
        AND cur.has_text
        AND b.ai_summary_source_version IS DISTINCT FROM cur.external_id`;
    return {
      promptHash: served.promptHash,
      modelDigest,
      staleVersionIds: stale.map((r) => r.id),
      refresh: true,
      coldBefore,
      today,
    };
  }

  /**
   * Enrich un-summarized bills with structured AI summaries from the
   * merged bill-status-summary prompt-service endpoint (#823). Runs as a
   * second pass after `syncBills` so extraction stays decoupled from
   * summarization — a new prompt-template version triggers re-enrichment
   * without re-extracting.
   *
   * Per #823 the LLM call now also re-classifies the bill's lifecycle
   * stage (status.stage), overwriting whatever the pattern matcher set.
   * Stage coverage rises from 8% (pattern-match only) → ~95%+ (LLM with
   * the region taxonomy in context).
   *
   * Which bills: with `hot`, those whose summary is missing or was written
   * under another prompt template, model build or bill version (K6, see
   * `hotSummaryCandidates`); without it, those with no summary. Bills the
   * LLM marks `{ skip: true }` keep that value, so they do not churn. A
   * failed attempt keeps the old summary and waits SUMMARY_RETRY_AFTER_DAYS.
   *
   * Cost telemetry: per-bill debug log + per-job summary log. LLM is local
   * Ollama (`qwen3.5:9b` by default), so cost is compute time, not $$ —
   * the telemetry is for noticing spikes and regressions. See #741.
   */
  private async enrichBillSummaries(
    regionId: string,
    stagePatterns: StagePattern[],
    lifecycleStages: LifecycleStageInput[] | null,
    maxBills?: number,
    hot?: { coldAfterDays: number; today: Date },
  ): Promise<EnrichmentCounts> {
    if (!this.promptClient || !this.llm) {
      return emptyEnrichmentCounts();
    }

    // Civics-data taxonomy is a hard prerequisite for the merged call —
    // the LLM has nothing to classify into without it. Onboarding a new
    // region means seeding civics_blocks before bills enrichment.
    if (!lifecycleStages || lifecycleStages.length === 0) {
      this.logger.warn(
        `Bill enrichment ${regionId}: skipping summarize phase — no civics_blocks.lifecycleStages taxonomy. Run a civics-extraction sync first.`,
      );
      return emptyEnrichmentCounts();
    }

    const live = hot
      ? await this.liveSummaryInputs(regionId, hot.coldAfterDays, hot.today)
      : undefined;
    if (hot && !live) {
      // No template at all: nothing could be composed.
      this.logger.warn(
        `Bill enrichment ${regionId}: skipping summarize phase — the ${BILL_SUMMARY_TEMPLATE} template could not be read`,
      );
      return emptyEnrichmentCounts();
    }

    const candidates = await this.db.bill.findMany({
      where: live
        ? hotSummaryCandidates(regionId, live)
        : {
            regionId,
            aiSummary: { equals: Prisma.DbNull },
            AND: [summaryRetryDue(new Date())],
          },
      // Bills never failed first, so a retry cannot crowd them out; then
      // bills with no summary, then the oldest; then by id, so each sync
      // takes the same bills in the same order.
      orderBy: [
        { aiSummaryFailedAt: { sort: 'asc', nulls: 'first' } },
        { aiSummaryGeneratedAt: { sort: 'asc', nulls: 'first' } },
        { id: 'asc' },
      ],
      select: BILL_ENRICHMENT_SELECT,
      take: maxBills,
    });

    const tracker = this.billTracker('summarize', candidates.length, {
      region: regionId,
    });
    if (candidates.length === 0) {
      tracker.complete();
      return emptyEnrichmentCounts();
    }

    const counts = emptyEnrichmentCounts();
    const tokensRef = { total: 0 };
    const startMs = Date.now();

    const stageIdSet = new Set(lifecycleStages.map((s) => s.id));
    const concurrency = this.billEnrichmentConcurrency;
    if (concurrency > 1) {
      tracker.note(`enriching with concurrency=${concurrency}`);
    }
    // Bounded-concurrency batches (#889 follow-up). enrichSingleBill is
    // self-contained and persists per-bill (writeStatusSummary) with no
    // shared mutable state, so bills are safe to run in parallel. Counter
    // and tracker updates happen after each batch resolves, in order, so
    // tallies stay deterministic. concurrency=1 == the prior serial loop.
    for (let i = 0; i < candidates.length; i += concurrency) {
      const batch = candidates.slice(i, i + concurrency);
      const results = await Promise.all(
        batch.map((bill) =>
          this.enrichSingleBill(
            bill,
            stagePatterns,
            lifecycleStages,
            stageIdSet,
          ),
        ),
      );
      results.forEach((result, j) => {
        this.applyEnrichmentResult(
          result,
          batch[j],
          counts,
          tokensRef,
          tracker,
        );
      });
    }
    const totalTokens = tokensRef.total;

    const totalDurationMs = Date.now() - startMs;
    tracker.complete();
    // Structured telemetry retained alongside the human-readable phase
    // log so the existing dashboards / log queries keep working.
    this.logger.log(
      {
        event: 'bill_enrichment_summary',
        regionId,
        billsEnriched: counts.enriched,
        billsSkippedNoText: counts.skipped,
        billsFailed: counts.failed,
        billsTooLargeForWindow: counts.tooLarge,
        billsTruncated: counts.truncated,
        totalTokens,
        totalDurationMs,
        avgTokensPerEnrichedBill:
          counts.enriched > 0 ? Math.round(totalTokens / counts.enriched) : 0,
      },
      `Bill enrichment ${regionId}: enriched=${counts.enriched} skipped=${counts.skipped} failed=${counts.failed} tooLargeForWindow=${counts.tooLarge} truncated=${counts.truncated} tokens=${totalTokens} ms=${totalDurationMs}`,
    );

    return counts;
  }

  /**
   * Fold one enrich result into the running tallies and emit its tracker
   * line. Extracted from the batch loop so enrichBillSummaries stays under
   * the SonarCloud cognitive-complexity gate. `tokensRef` is a boxed
   * accumulator so the running total survives across batches.
   */
  private applyEnrichmentResult(
    result: { outcome: EnrichmentOutcome; tokensUsed: number },
    bill: { billNumber: string },
    counts: EnrichmentCounts,
    tokensRef: { total: number },
    tracker: SyncPhaseTracker<BillSyncPhase>,
  ): void {
    counts[result.outcome] += 1;
    tokensRef.total += result.tokensUsed;
    const { outcomeLabel, outcome, reason } = describeEnrichmentResult(
      result.outcome,
      result.tokensUsed,
    );
    tracker.item({
      name: bill.billNumber,
      externalId: null,
      outcomeLabel,
      outcome,
      // As applyVotesResult does: the bucket puts "N too-large" in the
      // phase-complete line, and the reason labels pipeline_items_total.
      ...(reason ? { extraCounters: [reason], reason } : {}),
    });
  }

  /**
   * Phase 3 (votes_only): fetch + LLM-extract each bill's votes page and
   * upsert per-member rows. Runs in bounded-concurrency batches (#892) —
   * extractVotesOnlyPage is self-contained (findUnique → fetch → LLM →
   * linkBillVotes, all per-bill with no shared mutable state), so votes
   * pages are safe to run in parallel. Batch results are applied in slice
   * order, so tracker lines and the `updated` tally stay deterministic —
   * identical to the prior serial loop. concurrency=1 == that serial loop,
   * and only helps if the Ollama server accepts parallel requests
   * (OLLAMA_NUM_PARALLEL ≥ concurrency); otherwise calls queue server-side.
   */
  private async runVotesPhase(
    regionId: string,
    allVotesUrls: Array<{ url: string; ds: DataSourceConfig }>,
    repIndex: Map<string, { id: string; chamber: string }>,
  ): Promise<{ updated: number }> {
    const votesTracker = this.billTracker('votes_only', allVotesUrls.length, {
      region: regionId,
    });
    const concurrency = this.billVotesConcurrency;
    if (concurrency > 1) {
      votesTracker.note(`extracting votes with concurrency=${concurrency}`);
    }
    const updatedRef = { total: 0 };
    for (let i = 0; i < allVotesUrls.length; i += concurrency) {
      const batch = allVotesUrls.slice(i, i + concurrency);
      const results = await Promise.all(
        batch.map(({ url, ds }) =>
          this.extractVotesOnlyPage(regionId, url, ds, repIndex),
        ),
      );
      results.forEach((result, j) => {
        this.applyVotesResult(result, batch[j].url, updatedRef, votesTracker);
      });
    }
    votesTracker.complete();
    return { updated: updatedRef.total };
  }

  /**
   * Fold one votes_only extraction into the phase tracker and the boxed
   * `updated` tally. Extracted from the Phase 3 batch loop (#892) so
   * runVotesPhase stays under the SonarCloud cognitive-complexity gate.
   * Derives externalId/billNumber from the URL here (not in the parallel
   * map) so the tracker line is emitted in deterministic slice order.
   */
  private applyVotesResult(
    result: VotesExtractionResult,
    url: string,
    updatedRef: { total: number },
    tracker: SyncPhaseTracker<BillSyncPhase>,
  ): void {
    const externalId = this.safeBillIdFromUrl(url) ?? null;
    const billNumber = billNumberFromExternalId(externalId ?? undefined);
    const { outcome, count } = result;
    // Report the TRUE per-bill outcome (#889). The extraCounter bucket
    // (== the outcome string) makes the phase-complete summary show the
    // distribution, e.g. "... 4998 shell-missing, 20 extraction-failed".
    const mapped = VOTES_OUTCOME_TRACKING[outcome];
    tracker.item({
      name: billNumber,
      externalId,
      outcomeLabel:
        outcome === 'votes-upserted' ? `votes upserted (${count})` : outcome,
      outcome: mapped.counter,
      extraCounters: [outcome],
      // `VotesOutcome` is a closed nine-value union, so it is safe as a
      // label — and it is the distinction that matters: "4998 shell-missing"
      // and "20 extraction-failed" were visible only in the summary line.
      reason: outcome,
    });
    if (outcome === 'votes-upserted') updatedRef.total += 1;
  }

  /**
   * One bill's summary, for a reader's request (D7). The batch's own path —
   * same prerequisites, same write — so the summary, stage, lifecycle flags
   * and provenance are what the batch would have written.
   */
  async summarizeOne(
    billId: string,
  ): Promise<EnrichmentOutcome | 'not-found' | 'unavailable'> {
    if (!this.promptClient || !this.llm) return 'unavailable';
    const bill = await this.db.bill.findUnique({
      where: { id: billId },
      select: BILL_ENRICHMENT_SELECT,
    });
    if (!bill) return 'not-found';
    const lifecycleStages = await this.buildLifecycleStageInputs(bill.regionId);
    if (!lifecycleStages || lifecycleStages.length === 0) return 'unavailable';
    const result = await this.enrichSingleBill(
      bill,
      await this.buildStagePatterns(bill.regionId),
      lifecycleStages,
      new Set(lifecycleStages.map((s) => s.id)),
    );
    return result.outcome;
  }

  /**
   * Summarize one bill. An attempt that ends without one is recorded, unless
   * it failed while the model was unreachable.
   */
  private async enrichSingleBill(
    bill: BillEnrichmentCandidate,
    stagePatterns: StagePattern[],
    lifecycleStages: LifecycleStageInput[],
    stageIdSet: Set<string>,
  ): Promise<{
    outcome: EnrichmentOutcome;
    tokensUsed: number;
  }> {
    const result = await this.summarizeBill(
      bill,
      stagePatterns,
      lifecycleStages,
      stageIdSet,
    );
    // A refused or truncated bill keeps any summary it already has (and that
    // summary's sourceVersion, so it stays stale) and waits like any other
    // failure. Retrying a refusal costs no GPU time; it is refused again until
    // the window grows (#1429).
    const waits =
      WAITS_WITHOUT_CHECK.has(result.outcome) ||
      (result.outcome === 'failed' && (await this.modelReachable()));
    if (waits) await this.recordSummaryFailure(bill.id);
    return result;
  }

  private async modelReachable(): Promise<boolean> {
    try {
      return (await this.llm?.isAvailable()) ?? false;
    } catch {
      return false;
    }
  }

  private async recordSummaryFailure(billId: string): Promise<void> {
    try {
      await this.db.bill.update({
        where: { id: billId },
        data: { aiSummaryFailedAt: new Date() },
      });
    } catch (e) {
      this.logger.warn(
        `Could not record a failed summary for bill ${billId}: ${shortError(e)}`,
      );
    }
  }

  private async summarizeBill(
    bill: BillEnrichmentCandidate,
    stagePatterns: StagePattern[],
    lifecycleStages: LifecycleStageInput[],
    stageIdSet: Set<string>,
  ): Promise<{
    outcome: EnrichmentOutcome;
    tokensUsed: number;
  }> {
    try {
      const source = await this.billTextFor(bill);
      if (source === undefined) {
        this.logger.debug(
          `Bill enrichment: skipping ${bill.billNumber} — no bill text`,
        );
        return { outcome: 'skipped', tokensUsed: 0 };
      }
      const html = this.htmlToReadableText(source.text);

      const { promptText, promptVersion, promptHash } =
        await this.promptClient!.getBillStatusSummaryPrompt({
          regionId: bill.regionId,
          billNumber: bill.billNumber,
          sessionYear: bill.sessionYear,
          title: bill.title,
          html,
          lifecycleStages,
          priorStatus: bill.status ?? undefined,
          priorStage: bill.currentStageId ?? undefined,
        });

      const llmStart = Date.now();
      const llmResult = await this.llm!.generate(promptText, {
        maxTokens: 2000,
        temperature: 0.1,
        // Provider default is too short for the largest full-text bills
        // (#889 follow-up) — ~4.4% aborted without this. Env-tunable.
        requestTimeoutMs: this.billEnrichmentTimeoutMs,
        // #1429: a bill that cannot fit the window is refused before the
        // call. Its summary would be of a fragment, which we would discard.
        refuseIfPromptExceedsContext: true,
      });
      const llmMs = Date.now() - llmStart;
      const tokensUsed = llmResult.tokensUsed ?? 0;
      if (llmResult.promptTruncated) {
        // Numbers only: never the bill text or the model's answer.
        this.logger.warn(
          `Bill enrichment: ${bill.billNumber} not summarized, the model read ` +
            `${llmResult.tokensIn} of ~${llmResult.promptTokensEstimated} ` +
            `estimated tokens (${promptText.length} prompt chars)`,
        );
        return { outcome: 'truncated', tokensUsed };
      }

      const parsed = this.parseStatusSummaryResponse(
        llmResult.text,
        bill.billNumber,
      );
      if (!parsed) {
        return { outcome: 'failed', tokensUsed };
      }

      await this.writeStatusSummary(
        bill,
        parsed,
        { promptVersion, promptHash, sourceVersion: source.versionId },
        stagePatterns,
        stageIdSet,
      );

      this.logger.debug(
        {
          event: 'bill_enrichment',
          billId: bill.id,
          billNumber: bill.billNumber,
          promptVersion,
          tokensUsed,
          latencyMs: llmMs,
          llmSkip: parsed.skip === true,
        },
        `Bill enrichment ok: ${bill.billNumber} ${promptVersion} tokens=${tokensUsed} ms=${llmMs}`,
      );

      return { outcome: 'enriched', tokensUsed };
    } catch (e) {
      if (e instanceof PromptTooLargeError) {
        this.logger.warn(
          `Bill enrichment: ${bill.billNumber} too large for the context ` +
            `window (~${e.estimatedTokens} tokens + ${e.maxTokens} output > ` +
            `${e.contextTokens})`,
        );
        return { outcome: 'tooLarge', tokensUsed: 0 };
      }
      this.logger.warn(
        `Bill enrichment failed for ${bill.billNumber}: ${shortError(e)}`,
      );
      return { outcome: 'failed', tokensUsed: 0 };
    }
  }

  /**
   * The text a bill's summary is written from, and the export version it is
   * (K6). An official bill's is its current version in the export mirror
   * (`bills-phase-b.md`, D9), so no page is fetched; a page-scraped bill's is
   * fetched from its full-text URL and has no version.
   */
  private async billTextFor(
    bill: BillEnrichmentCandidate,
  ): Promise<{ text: string; versionId?: string } | undefined> {
    if (bill.statusSource === 'official') {
      const current = await this.db.pubinfoBillVersion.findFirst({
        where: { billId: bill.externalId },
        // Ties broken as liveSummaryInputs breaks them, so both name the
        // same version and a summary cannot look stale forever.
        orderBy: [{ versionNum: 'asc' }, { externalId: 'asc' }],
        select: { externalId: true, billXml: true },
      });
      return current?.billXml
        ? { text: current.billXml, versionId: current.externalId }
        : undefined;
    }
    return bill.fullTextUrl
      ? { text: await this.fetchUrlText(bill.fullTextUrl) }
      : undefined;
  }

  /**
   * Parse the merged bill-status-summary LLM response. Returns null when
   * the payload is missing/non-object/array — caller treats that as
   * `failed`: `aiSummary` stays NULL and the bill is retried once
   * SUMMARY_RETRY_AFTER_DAYS have passed.
   */
  private parseStatusSummaryResponse(
    text: string,
    billNumber: string,
  ): BillStatusSummaryShape | null {
    const candidate = extractJsonObjectSlice(text);
    if (!candidate) {
      this.logger.warn(`Bill enrichment: no JSON returned for ${billNumber}`);
      return null;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(candidate);
    } catch {
      // Not the parser's message: V8 quotes the model's output in it.
      this.logger.warn(`Bill enrichment: unparseable JSON for ${billNumber}`);
      return null;
    }
    // Reject non-object payloads — the LLM occasionally returns `null` or
    // `[]` instead of the structured object. Storing those would lock the
    // bill out of the retry query (`ai_summary IS NULL`) with garbage in
    // the column. Counted as failed → retried next sync.
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      this.logger.warn(
        `Bill enrichment: non-object JSON payload for ${billNumber}`,
      );
      return null;
    }
    return raw as BillStatusSummaryShape;
  }

  /**
   * Apply the merged response to the bill row:
   *   - `{ skip: true }` → store the sentinel verbatim in `aiSummary` so
   *     the bill stops cycling through enrichment on every sync (mirrors
   *     the pre-#823 behavior).
   *   - Otherwise → write the `summary` JSONB (drop-in shape for existing
   *     consumers) and a runtime-validated `currentStageId`. When the LLM
   *     reports `status.changed === false` we still write because this
   *     bill arrived here via `ai_summary IS NULL` — the changed flag
   *     just disambiguates intent for future re-enrich loops.
   *
   * **The LLM's `status.raw`, `lastActionSnippet` and `lastActionDate` are
   * NOT written** (owner decision, 2026-10-22). Since F4 those columns drive
   * isDead/isActive — and so whether a bill is in the personalized feed —
   * and this model reads the full-text page, not the status page. A
   * hallucinated "Died", or a prompt example copied as an answer (seen on
   * this project with nemotron), would drop a live bill from the feed; an
   * invented current-year date would keep a closed session's bill active.
   * The official status page, read by extraction and the status-only
   * re-check, stays the only source of those three. `status.raw` still
   * feeds the stage fallback in `validateStageId`.
   */
  private async writeStatusSummary(
    bill: BillEnrichmentCandidate,
    parsed: BillStatusSummaryShape,
    prompt: {
      promptVersion: string;
      promptHash: string;
      sourceVersion?: string;
    },
    stagePatterns: StagePattern[],
    stageIdSet: Set<string>,
  ): Promise<void> {
    // #1149 — the attribution triple, on the skip sentinel too: "this
    // prompt+model decided to skip" is a provenance fact like any other.
    // `aiSummaryVersion` predates `aiSummaryPromptVersion` and stays
    // written for existing consumers; the prompt_* columns are the
    // CivicsBlock-convention set.
    const provenance = {
      aiSummaryVersion: prompt.promptVersion,
      aiSummaryPromptVersion: prompt.promptVersion,
      aiSummaryPromptHash: prompt.promptHash,
      aiSummaryLlmModel: this.llm?.getModelName() ?? null,
      // The exact model build (F3/K6), so a summary can be regenerated when
      // the model changes as well as when the prompt does.
      aiSummaryLlmDigest: (await this.llm?.getModelDigest()) ?? null,
      aiSummaryGeneratedAt: new Date(),
      aiSummaryFailedAt: null,
      // Which text the summary describes (K6).
      aiSummarySourceVersion: prompt.sourceVersion ?? null,
    };
    if (parsed.skip === true) {
      await this.db.bill.update({
        where: { id: bill.id },
        data: {
          aiSummary: { skip: true } as Prisma.InputJsonValue,
          ...provenance,
        },
      });
      return;
    }

    const summary: BillAiSummaryShape = parsed.summary ?? {};
    const status = parsed.status ?? {};
    const validatedStage = this.validateStageId(
      status.stage,
      bill,
      stagePatterns,
      stageIdSet,
    );
    // Through the lifecycle writer, because the stage it sets feeds
    // isDead/isActive — until F4 this write moved the stage and left the
    // flags describing the old one. Only the stage: see the docblock for
    // why the status-page fields are not the LLM's to write.
    await writeBillLifecycleFields(
      this.db,
      bill,
      // `?? undefined`: "no stage fits" leaves the stored stage alone. As
      // null it CLEARED it — one `unknown` could erase a failed-passage or
      // chaptered stage and, since F4, put a dead bill back in the feed.
      { currentStageId: validatedStage ?? undefined },
      { aiSummary: summary as Prisma.InputJsonValue, ...provenance },
    );
  }

  /**
   * Resolve the stage id we'll write to the bill row. Trust the LLM's
   * classification when it lands inside the region's taxonomy; otherwise
   * fall back to the deterministic pattern matcher.
   *
   * Logging is split by level so post-launch alerting has a clean drift
   * signal:
   *   - `"unknown"` is the documented "no stage fits" answer — expected
   *     for bills mid-paperwork — and logs at debug.
   *   - An out-of-taxonomy id is a prompt-template / model-drift signal
   *     and logs at warn so log-based alerts can target it.
   *
   * Returns `null` when neither the LLM nor the pattern matcher resolves —
   * the column stays NULL and the bill is eligible for the next sync.
   */
  private validateStageId(
    llmStage: string | undefined,
    bill: BillEnrichmentCandidate,
    stagePatterns: StagePattern[],
    stageIdSet: Set<string>,
  ): string | null {
    if (llmStage && llmStage !== 'unknown' && stageIdSet.has(llmStage)) {
      if (this.officialStatusAllows(llmStage, bill, stagePatterns)) {
        return llmStage;
      }
      this.logger.warn(
        {
          event: 'bill_dead_stage_uncorroborated',
          billId: bill.id,
          billNumber: bill.billNumber,
          regionId: bill.regionId,
          llmStage,
        },
        `Bill ${bill.billNumber}: LLM stage ${llmStage} would mark it dead ` +
          `but the official status does not say so — not accepted`,
      );
    }
    // The OFFICIAL status, not the LLM's `status.raw`: the owner decision
    // that keeps the LLM off the status-page columns would mean little if
    // its status text could still pick the stage here.
    const fallback = this.resolveStageFromStatus(bill.status, stagePatterns);
    const outOfTaxonomy =
      llmStage !== undefined &&
      llmStage !== 'unknown' &&
      !stageIdSet.has(llmStage);
    const logPayload = {
      event: 'bill_stage_resolution_fallback',
      billId: bill.id,
      billNumber: bill.billNumber,
      regionId: bill.regionId,
      llmStage: llmStage ?? null,
      outOfTaxonomy,
      fallback: fallback ?? null,
    };
    const logMessage = `Bill ${bill.billNumber}: stage fallback (llmStage=${llmStage ?? 'null'}) → ${fallback ?? 'null'}`;
    if (outOfTaxonomy) {
      // Drift signal — alertable.
      this.logger.warn(logPayload, logMessage);
    } else {
      // Expected sometimes ("unknown" from the LLM, or absent stage field) —
      // visible at debug only so it doesn't drown the drift signal.
      this.logger.debug(logPayload, logMessage);
    }
    return fallback;
  }

  /**
   * A stage that would mark the bill dead (`failed-passage`) is the one LLM
   * choice that drops a bill from the feed, so it needs the official status
   * to agree — a dead status, or the status's own pattern-matched stage.
   * Any other taxonomy stage is accepted as before. Costs nothing on current
   * data: every `failed-passage` bill in dev already has a dead status.
   */
  private officialStatusAllows(
    stageId: string,
    bill: BillEnrichmentCandidate,
    stagePatterns: StagePattern[],
  ): boolean {
    if (!isDeadStageId(stageId)) return true;
    return (
      statusSaysDead(bill.status, bill.lastAction) ||
      this.resolveStageFromStatus(bill.status, stagePatterns) === stageId
    );
  }

  private async discoverBillUrls(
    ds: DataSourceConfig,
    registeredHosts: Set<string>,
    maxBills?: number,
  ): Promise<{ statusUrls: string[]; votesUrls: string[] }> {
    if (!ds.billDiscovery) {
      const { urls } = await this.crawlCivicsUrls(ds, registeredHosts);
      return {
        statusUrls: urls.filter((u) => u.includes('billStatusClient.xhtml')),
        votesUrls: urls.filter((u) => u.includes('billVotesClient.xhtml')),
      };
    }

    const { navLinkPattern, statusPageTemplate, votesPageTemplate } =
      ds.billDiscovery;

    const seedUrl = new URL(ds.url);
    if (
      seedUrl.protocol !== 'https:' ||
      !registeredHosts.has(seedUrl.hostname)
    ) {
      this.logger.error(
        `Bills discovery rejected: ${seedUrl.hostname} is not a registered host`,
      );
      return { statusUrls: [], votesUrls: [] };
    }

    const limit = maxBills ?? Infinity;
    let html: string;
    try {
      html = await this.fetchUrlText(ds.url);
    } catch (e) {
      this.logger.warn(
        `Bills: failed to fetch seed ${ds.url}: ${(e as Error).message}`,
      );
      return { statusUrls: [], votesUrls: [] };
    }

    const decoded = html.replace(/&amp;/g, '&');
    const re = new RegExp(navLinkPattern, 'g');
    const seen = new Set<string>();
    let m: RegExpExecArray | null;
    while ((m = re.exec(decoded)) !== null && seen.size < limit) {
      seen.add(m[1]);
    }

    const base = `${seedUrl.protocol}//${seedUrl.host}`;
    const statusUrls: string[] = [];
    const votesUrls: string[] = [];
    for (const billId of seen) {
      statusUrls.push(
        `${base}${statusPageTemplate.replace('{bill_id}', billId)}`,
      );
      votesUrls.push(
        `${base}${votesPageTemplate.replace('{bill_id}', billId)}`,
      );
    }

    return { statusUrls, votesUrls };
  }

  private async buildRepNameIndex(
    _: string,
  ): Promise<Map<string, { id: string; chamber: string }>> {
    const reps = await this.db.representative.findMany({
      where: { deletedAt: null },
      select: { id: true, name: true, chamber: true },
    });
    const index = new Map<string, { id: string; chamber: string }>();
    for (const r of reps) {
      index.set(r.name.toLowerCase().trim(), { id: r.id, chamber: r.chamber });
      const lastName = r.name.split(/\s+/).pop()?.toLowerCase() ?? '';
      if (lastName && !index.has(lastName)) {
        index.set(lastName, { id: r.id, chamber: r.chamber });
      }
    }
    return index;
  }

  private async buildCommitteeNameIndex(): Promise<Map<string, string>> {
    const committees = await this.db.legislativeCommittee.findMany({
      where: { deletedAt: null },
      select: { id: true, name: true },
    });
    const index = new Map<string, string>();
    // Exact canonical keys first — the original behavior, never regressed.
    for (const c of committees) {
      index.set(c.name.toLowerCase().trim(), c.id);
    }
    // Normalized-core aliases so verbose extracted names ("Assembly Committee on
    // Appropriations") resolve to short canonical committees ("Appropriations").
    // Collect ids per normalized key, then add only unambiguous ones (a core
    // shared by ≥2 committees is skipped — never mis-link) that aren't already
    // an exact key (#908).
    const byNorm = new Map<string, string[]>();
    for (const c of committees) {
      const norm = normalizeCommitteeName(c.name);
      if (!norm) continue;
      const ids = byNorm.get(norm) ?? [];
      ids.push(c.id);
      byNorm.set(norm, ids);
    }
    for (const [norm, ids] of byNorm) {
      if (ids.length === 1 && !index.has(norm)) index.set(norm, ids[0]);
    }
    return index;
  }

  private resolveRepByName(
    name: string,
    index: Map<string, { id: string; chamber: string }>,
  ): string | undefined {
    const normalized = name.toLowerCase().trim();
    const exact = index.get(normalized);
    if (exact) return exact.id;
    const lastName = normalized.split(/\s+/).pop() ?? '';
    return lastName ? index.get(lastName)?.id : undefined;
  }

  private extractBillPublishedAt(html: string): string | null {
    const m = html.match(
      /Date Published:\s*(\d{1,2}\/\d{1,2}\/\d{4}\s+\d{1,2}:\d{2}\s+[AP]M)/i,
    );
    return m ? m[1].trim() : null;
  }

  private async checkBillSkipCondition(
    billId: string,
    sourceUrl: string,
    textPageTemplate: string,
  ): Promise<Date | 'skipped' | null> {
    const base = new URL(sourceUrl).origin;
    const textUrl = `${base}${textPageTemplate.replace('{bill_id}', billId)}`;
    try {
      if (new URL(textUrl).hostname !== new URL(sourceUrl).hostname) {
        this.logger.warn(
          `Bills skip-check: textPageTemplate hostname mismatch, skipping for ${sourceUrl}`,
        );
        return null;
      }
      const textHtml = await this.fetchUrlText(textUrl);
      const remoteStr = this.extractBillPublishedAt(textHtml);
      if (!remoteStr) return null;

      const remoteDate = new Date(`${remoteStr} UTC`);
      if (isNaN(remoteDate.getTime())) return null;

      const existing = await this.db.bill.findUnique({
        where: { externalId: billId },
        select: { sourcePublishedAt: true },
      });
      if (
        existing?.sourcePublishedAt &&
        existing.sourcePublishedAt.getTime() === remoteDate.getTime()
      ) {
        return 'skipped';
      }
      return remoteDate;
    } catch {
      return null;
    }
  }

  private safeBillIdFromUrl(url: string): string | undefined {
    const id = parseBillId(url);
    if (id === undefined && !URL.canParse(url)) {
      this.logger.warn(`Bills: malformed bill URL skipped: ${url}`);
    }
    return id;
  }

  /**
   * Extract change-detection signals from billStatusClient.xhtml for the
   * status-only re-check path (#689). Targets the actual leginfo markup:
   *
   *   - lastActionDate: <span id="lastAction" class="statusLabel">M/D/YY</span>
   *   - lastAction:    first row of the action history table
   *                    (<td scope="row">DATE</td><td>TEXT</td>)
   *
   * Note: the leginfo `status` cell ("Inactive Bill - Chaptered") differs
   * from the LLM-normalized DB `status` ("Chaptered"), so it is NOT used
   * for change detection — a raw-vs-normalized mismatch would trigger a
   * false positive on every check. Caller compares only lastActionDate +
   * lastAction text, which the LLM stores verbatim.
   */
  private extractBillStatusFields(html: string): {
    lastAction: string | null;
    lastActionDate: Date | null;
  } {
    const clean = (raw: string): string =>
      raw
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/\s+/g, ' ')
        .trim();

    // <span id="lastAction"...>M/D/YY</span> — 2-digit year on leginfo
    const dateMatch = html.match(
      /<span\s+id="lastAction"[^>]*>\s*(\d{1,2})\/(\d{1,2})\/(\d{2,4})\s*</i,
    );
    let lastActionDate: Date | null = null;
    if (dateMatch) {
      const [, m, d, yRaw] = dateMatch;
      const year = yRaw.length === 2 ? 2000 + Number(yRaw) : Number(yRaw);
      const dt = new Date(Date.UTC(year, Number(m) - 1, Number(d)));
      if (!isNaN(dt.getTime())) lastActionDate = dt;
    }

    // First action history row: <td scope="row">DATE</td><td>TEXT</td>
    const actionMatch = html.match(
      /<td\s+scope="row">\s*\d{1,2}\/\d{1,2}\/\d{2,4}\s*<\/td>\s*<td>\s*([^<]+?)\s*</i,
    );
    const lastAction = actionMatch ? clean(actionMatch[1]) || null : null;

    return { lastAction, lastActionDate };
  }

  /**
   * Status-only re-check for every bill with a prior DB row (#819,
   * generalizing #689). Fetches the status page, parses lastAction +
   * lastActionDate cheaply (no LLM), and skips the full extract path
   * when neither has moved. The LLM-normalized `status` field is
   * intentionally NOT compared — the LLM rewrites the raw leginfo
   * status ("Inactive Bill - Chaptered" → "Chaptered") so a raw-vs-
   * normalized comparison would false-positive every time.
   *
   * Coverage: pre-#819 this only fired for bills flagged by the
   * journal linker (`needsStatusRecheck=true`) or the weekly backstop.
   * Unflagged bills fell to the text-page `sourcePublishedAt` skip
   * (Mechanism B) — which silently missed status-only changes (e.g.
   * committee amendments) that didn't re-publish the bill text.
   * Removing the flag gate closes that silent-drift gap; the existing
   * `needsStatusRecheck` flag is retained as documentation (journal
   * linker still sets it; the clear-after-skip path still clears it)
   * but is no longer load-bearing for skip eligibility.
   *
   * `forceStatusRecheck` semantics: when true, bypass the cheap parse
   * entirely and fall through to full LLM extraction. This is the
   * operator override for "I don't trust DB state, re-extract from
   * scratch." Pre-#819 the same flag meant "force the cheap parse to
   * fire" — a subtle weaker guarantee since the cheap parse could
   * still skip the LLM. The new semantics match the parameter name.
   *
   * Takes `existing` as a parameter to avoid a per-bill `findUnique` —
   * callers pre-load via `loadBillSkipMetadata` at sync start.
   */
  private async tryStatusOnlyRecheck(
    statusUrl: string,
    forceStatusRecheck: boolean,
    existing: BillSkipRecord | undefined,
  ): Promise<'unchanged' | 'fall-through'> {
    if (!existing) return 'fall-through'; // brand-new bill, full extraction
    // Operator override — skip the cheap parse, force LLM re-extraction.
    if (forceStatusRecheck) return 'fall-through';

    let html: string;
    try {
      html = await this.fetchUrlText(statusUrl);
    } catch {
      return 'fall-through';
    }
    const fields = this.extractBillStatusFields(html);

    // Both signals must parse cleanly. If the page structure shifts and a
    // regex breaks, fall through to LLM so we don't silently drift.
    if (fields.lastAction == null || fields.lastActionDate == null) {
      return 'fall-through';
    }

    const lastActionChanged = fields.lastAction !== existing.lastAction;
    const dateChanged =
      existing.lastActionDate == null ||
      existing.lastActionDate.getTime() !== fields.lastActionDate.getTime();

    if (lastActionChanged || dateChanged) {
      // Something new on the page — defer to LLM for authoritative update.
      // The LLM path clears needsStatusRecheck in its upsert.
      return 'fall-through';
    }

    // No material change. Clear the flag (idempotent on already-false) and skip.
    await this.db.bill.update({
      where: { id: existing.id },
      data: { needsStatusRecheck: false },
    });
    return 'unchanged';
  }

  /**
   * Pre-load the per-bill metadata that the inner loop needs for skip-gating
   * decisions (status-only re-check + sourcePublishedAt skip).
   *
   * Eliminates a per-bill `findUnique` in the iteration loop: with ~5k bills
   * per CA sync that's ~5k round-trips replaced by one bulk SELECT.
   */
  private async loadBillSkipMetadata(
    regionId: string,
  ): Promise<Map<string, BillSkipRecord>> {
    const rows = await this.db.bill.findMany({
      where: { regionId },
      select: {
        id: true,
        externalId: true,
        sourcePublishedAt: true,
        lastAction: true,
        lastActionDate: true,
        needsStatusRecheck: true,
      },
    });
    return new Map(rows.map((r) => [r.externalId, r]));
  }

  private parseBillJson(
    candidate: string,
    sourceUrl: string,
  ): (Partial<Bill> & { billNumber: string; title: string }) | null {
    let raw: Partial<Bill>;
    try {
      raw = JSON.parse(candidate) as Partial<Bill>;
    } catch {
      this.logger.warn(`Bills extraction: JSON parse failed for ${sourceUrl}`);
      return null;
    }
    if (!raw.billNumber || !raw.title) {
      this.logger.warn(
        `Bills extraction: missing required fields at ${sourceUrl}`,
      );
      return null;
    }
    return raw as Partial<Bill> & { billNumber: string; title: string };
  }

  private async extractAndUpsertBillPage(
    regionId: string,
    sourceUrl: string,
    ds: DataSourceConfig,
    repIndex: Map<string, { id: string; chamber: string }>,
    committeeIndex: Map<string, string>,
    stagePatterns: StagePattern[],
  ): Promise<'created' | 'updated' | 'skipped' | 'failed'> {
    if (!this.promptClient || !this.llm) return 'failed';
    try {
      let sourcePublishedAt: Date | null = null;
      let billId: string | undefined;
      try {
        billId = new URL(sourceUrl).searchParams.get('bill_id') ?? undefined;
      } catch {
        /* invalid URL */
      }

      if (billId && ds.billDiscovery?.textPageTemplate) {
        const skipResult = await this.checkBillSkipCondition(
          billId,
          sourceUrl,
          ds.billDiscovery.textPageTemplate,
        );
        if (skipResult === 'skipped') return 'skipped';
        if (skipResult instanceof Date) sourcePublishedAt = skipResult;
      }

      const html = await this.fetchUrlText(sourceUrl);
      const content = this.htmlToReadableText(html);
      const sessionYear = this.inferSessionYear(sourceUrl);

      const { promptText } = await this.promptClient.getBillExtractionPrompt({
        regionId,
        sourceUrl,
        sessionYear,
        html: content,
      });

      const llmResult = await this.llm.generate(promptText, {
        maxTokens: ds.llmMaxTokens ?? 8000,
        temperature: 0.1,
        requestTimeoutMs: ds.llmRequestTimeoutMs,
      });

      const candidate = extractJsonObjectSlice(llmResult.text);
      if (!candidate) {
        this.logger.warn(`Bills extraction: no JSON for ${sourceUrl}`);
        return 'failed';
      }

      const raw = this.parseBillJson(candidate, sourceUrl);
      if (!raw) return 'failed';

      const externalId =
        billId ?? raw.externalId ?? this.buildBillExternalId(raw);
      const authorId = raw.authorName
        ? this.resolveRepByName(raw.authorName, repIndex)
        : undefined;
      const existing = await this.db.bill.findUnique({
        where: { externalId },
        select: { id: true },
      });

      const measureTypeCode =
        raw.measureTypeCode ?? this.inferMeasureTypeCode(raw.billNumber);
      if (!measureTypeCode) {
        this.logger.warn(
          `Bills extraction: cannot determine measureTypeCode for "${raw.billNumber}" at ${sourceUrl}`,
        );
        return 'failed';
      }

      const resolvedCurrentStageId =
        raw.currentStageId ??
        this.resolveStageFromStatus(raw.status, stagePatterns);
      const resolvedSessionYear = raw.sessionYear ?? sessionYear;
      const resolvedLastActionDate = raw.lastActionDate
        ? new Date(raw.lastActionDate as unknown as string)
        : null;

      // Snapshot now() once so both lifecycle helpers see the same moment —
      // avoids a sub-millisecond drift between today and activeSessionYears.
      const now = new Date();
      const lifecycleInput = {
        status: raw.status ?? null,
        currentStageId: resolvedCurrentStageId,
        sessionYear: resolvedSessionYear,
        lastAction: raw.lastAction ?? null,
        lastActionDate: resolvedLastActionDate,
      };

      const billData = {
        regionId,
        billNumber: raw.billNumber,
        sessionYear: resolvedSessionYear,
        measureTypeCode,
        title: raw.title,
        subject: raw.subject ?? null,
        status: raw.status ?? null,
        // Page-scraped: the lifecycle refresh may recompute flags from it
        // (bills-phase-b.md, B8).
        statusSource: 'page',
        currentStageId: resolvedCurrentStageId,
        lastAction: raw.lastAction ?? null,
        lastActionDate: resolvedLastActionDate,
        fiscalImpact: raw.fiscalImpact ?? null,
        fullTextUrl: raw.fullTextUrl ?? null,
        authorId: authorId ?? null,
        authorName: raw.authorName ?? null,
        sourceUrl,
        sourcePublishedAt,
        // A successful full extraction always clears the status-recheck
        // flag — whether the bill arrived here via the journal flag or the
        // weekly backstop, the LLM update is authoritative. See #689.
        needsStatusRecheck: false,
        // Procedural lifecycle flags (#747). Computed at write time so list/
        // search/feed queries don't re-evaluate the rules per row. The two
        // booleans form a 3-way partition (active | passed/chaptered |
        // dead); see bill-lifecycle.ts for the rules. Sync re-evaluates on
        // each run — the helpers are deterministic, so re-runs are no-ops
        // until the source status changes.
        ...lifecycleFlags(lifecycleInput, now),
        extractedAt: now,
        // Which run produced this version of the row (#1280) — applied on
        // update as well as create, because during an incident the question
        // is which run wrote what is there now.
        ...rowProvenance(raw),
      };
      const bill = await this.db.bill.upsert({
        where: { externalId },
        create: { externalId, ...billData },
        update: billData,
        select: { id: true },
      });

      await this.linkBillCoAuthors(bill.id, raw.coAuthorNames ?? [], repIndex);
      await this.linkBillCommittees(
        bill.id,
        raw.committeeNames ?? [],
        committeeIndex,
      );
      await this.linkBillVotes(bill.id, raw.votes ?? [], repIndex, sourceUrl);

      return existing ? 'updated' : 'created';
    } catch (e) {
      this.logger.warn(
        `Bills extraction failed for ${sourceUrl}: ${(e as Error).message}`,
      );
      return 'failed';
    }
  }

  /**
   * Per-bill outcome of votes_only extraction. Split out (#889) so the
   * caller can report the TRUE reason instead of blanket-logging
   * "no bill shell yet" — which conflated shell-missing, no-votes, and
   * extraction failures and masked a real extraction bug as a lookup miss.
   */
  private async extractVotesOnlyPage(
    regionId: string,
    sourceUrl: string,
    ds: DataSourceConfig,
    repIndex: Map<string, { id: string; chamber: string }>,
  ): Promise<VotesExtractionResult> {
    if (!this.promptClient || !this.llm) {
      return { outcome: 'providers-unavailable', count: 0 };
    }

    let billIdParam: string | null;
    try {
      billIdParam = new URL(sourceUrl).searchParams.get('bill_id');
    } catch {
      return { outcome: 'no-bill-id', count: 0 };
    }
    if (!billIdParam) return { outcome: 'no-bill-id', count: 0 };

    const bill = await this.db.bill.findUnique({
      where: { externalId: billIdParam },
      select: { id: true },
    });
    if (!bill) return { outcome: 'shell-missing', count: 0 };

    // Fetch is a separate failure mode from extraction — a votes page that
    // 404s or times out shouldn't read as "extraction-failed".
    let content: string;
    try {
      const html = await this.fetchUrlText(sourceUrl);
      content = this.htmlToReadableText(html);
    } catch (e) {
      this.logger.warn(
        `Bills: votes page fetch failed for ${sourceUrl}: ${(e as Error).message}`,
      );
      return { outcome: 'fetch-failed', count: 0 };
    }

    try {
      const sessionYear = this.inferSessionYear(sourceUrl);

      // Votes-specific prompt (#889). Previously this reused
      // getBillExtractionPrompt — a bill-METADATA prompt — which never
      // emitted a votes[] array, so every bill extracted 0 votes.
      const { promptText } =
        await this.promptClient.getBillVotesExtractionPrompt({
          regionId,
          sourceUrl,
          sessionYear,
          billId: billIdParam,
          html: content,
        });

      const llmResult = await this.llm.generate(promptText, {
        maxTokens: ds.llmMaxTokens ?? this.billVotesMaxTokens,
        temperature: 0.1,
        requestTimeoutMs:
          ds.llmRequestTimeoutMs ?? this.billVotesRequestTimeoutMs,
      });

      // A large roll-call whose votes JSON exceeds maxTokens is truncated
      // mid-object, so no complete `{...}` slice is found (#894). Surface it
      // as its own outcome — the fix is to raise BILL_VOTES_MAX_TOKENS, not
      // to debug the parser.
      const candidate = extractJsonObjectSlice(llmResult.text);
      if (!candidate) {
        this.logger.warn(
          `Bills: votes extraction produced no JSON object for ${sourceUrl} ` +
            `(${llmResult.text.length} chars; likely maxTokens truncation)`,
        );
        return { outcome: 'extraction-empty', count: 0 };
      }

      let raw: RollCallExtraction;
      try {
        raw = JSON.parse(candidate) as RollCallExtraction;
      } catch (e) {
        this.logger.warn(
          `Bills: votes JSON parse failed for ${sourceUrl}: ` +
            `${(e as Error).message} (candidate ${candidate.length} chars; ` +
            `likely maxTokens truncation)`,
        );
        return { outcome: 'extraction-unparseable', count: 0 };
      }

      // The votes template emits chamber-level roll-call records; flatten to
      // the per-member BillVote[] shape linkBillVotes / bill_votes expect.
      const votes = this.flattenRollCall(raw, billIdParam, sourceUrl);
      if (votes.length === 0) return { outcome: 'no-votes-on-page', count: 0 };

      await this.linkBillVotes(bill.id, votes, repIndex, sourceUrl);
      this.logger.log(
        `Bills: merged ${votes.length} vote(s) for ${billIdParam}`,
      );
      return { outcome: 'votes-upserted', count: votes.length };
    } catch (e) {
      this.logger.warn(
        `Bills: votes extraction failed for ${sourceUrl}: ${(e as Error).message}`,
      );
      return { outcome: 'extraction-failed', count: 0 };
    }
  }

  /**
   * Flatten the votes-extraction roll-call shape
   * `{ votes: [{ chamber, date, motionText, members: [{ name, position }] }] }`
   * into the flat per-member `BillVote[]` the linker consumes. Chamber-level
   * yesCount/noCount tallies are not persisted (the bill_votes table is
   * per-member); members with an unrecognized position — and whole records
   * with a missing/unparseable `date` — are dropped rather than fabricated
   * (`voteDate` is a NOT NULL DATE column; an Invalid Date would reject the
   * entire per-bill insert). Returns [] on `{ skip: true }` or absent votes.
   */
  private flattenRollCall(
    raw: RollCallExtraction,
    billExternalId: string,
    sourceUrl: string,
  ): Bill['votes'] {
    if (raw.skip || !Array.isArray(raw.votes)) return [];
    const flat: Bill['votes'] = [];
    for (const record of raw.votes) {
      if (!record || !Array.isArray(record.members)) continue;
      // Drop the whole record if the date is missing or unparseable — a
      // NOT NULL @db.Date column can't take an Invalid Date, and one bad
      // row would abort createMany for every vote on the bill.
      const voteDate = record.date ? new Date(record.date) : new Date(NaN);
      if (Number.isNaN(voteDate.getTime())) continue;
      const rows = this.flattenRecordMembers(
        record,
        voteDate,
        billExternalId,
        sourceUrl,
      );
      // Surface the "parsed a roll-call but kept nothing" case — it's an
      // extraction-quality signal, not a benign no-votes page (#889 S2).
      if (record.members.length > 0 && rows.length === 0) {
        this.logger.debug(
          `Bills: votes record for ${billExternalId} had ${record.members.length} member(s) but none survived normalization`,
        );
      }
      flat.push(...rows);
    }
    return flat;
  }

  /**
   * Map one roll-call record's members to flat BillVote rows, dropping any
   * member with a missing name or unrecognized position (never fabricated).
   * Extracted from flattenRollCall to keep both under the complexity gate.
   */
  private flattenRecordMembers(
    record: RollCallRecord,
    voteDate: Date,
    billExternalId: string,
    sourceUrl: string,
  ): Bill['votes'] {
    const rows: Bill['votes'] = [];
    for (const m of record.members ?? []) {
      const position = normalizeVotePosition(m?.position);
      if (!m?.name || !position) continue;
      rows.push({
        billExternalId,
        representativeName: m.name,
        chamber: record.chamber ?? '',
        voteDate,
        position,
        motionText: record.motionText ?? undefined,
        sourceUrl,
      });
    }
    return rows;
  }

  private buildBillExternalId(raw: Partial<Bill>): string {
    const year = (raw.sessionYear ?? '').replace(/\D/g, '');
    const num = (raw.billNumber ?? '').replace(/\s/g, '');
    return `${year}${num}`;
  }

  private inferMeasureTypeCode(billNumber: string): string | null {
    return (
      billNumber
        .replace(/\s*\d+.*$/, '')
        .trim()
        .toUpperCase() || null
    );
  }

  private inferSessionYear(url: string): string {
    try {
      const billId = new URL(url).searchParams.get('bill_id');
      if (billId) {
        const m = billId.match(/^(\d{4})(\d{4})/);
        if (m && Number(m[2]) === Number(m[1]) + 1) return `${m[1]}-${m[2]}`;
      }
    } catch {
      /* invalid URL, fall through */
    }
    const m = url.match(/(\d{4})(\d{4})/);
    if (m && Number(m[2]) === Number(m[1]) + 1) return `${m[1]}-${m[2]}`;
    const y = new Date().getFullYear();
    return `${y}-${y + 1}`;
  }

  private async linkBillCoAuthors(
    billId: string,
    names: string[],
    repIndex: Map<string, { id: string; chamber: string }>,
  ): Promise<void> {
    await this.db.billCoAuthor.deleteMany({ where: { billId } });
    const rows = names
      .map((name) => {
        const repId = this.resolveRepByName(name, repIndex);
        return repId
          ? { billId, representativeId: repId, coAuthorType: 'coauthor' }
          : null;
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);
    if (rows.length > 0) {
      await this.db.billCoAuthor.createMany({
        data: rows,
        skipDuplicates: true,
      });
    }
  }

  private async linkBillCommittees(
    billId: string,
    names: string[],
    committeeIndex: Map<string, string>,
  ): Promise<void> {
    await this.db.billCommitteeAssignment.deleteMany({ where: { billId } });
    const rows = names
      .map((name) => {
        // Exact match first; fall back to the normalized-core alias so verbose
        // extracted names link to short canonical committees (#908).
        const committeeId =
          committeeIndex.get(name.toLowerCase().trim()) ??
          committeeIndex.get(normalizeCommitteeName(name));
        return committeeId
          ? { billId, legislativeCommitteeId: committeeId }
          : null;
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);
    if (rows.length > 0) {
      await this.db.billCommitteeAssignment.createMany({
        data: rows,
        skipDuplicates: true,
      });
    }
  }

  private async linkBillVotes(
    billId: string,
    votes: Bill['votes'],
    repIndex: Map<string, { id: string; chamber: string }>,
    sourceUrl: string,
  ): Promise<void> {
    if (votes.length === 0) return;
    await this.db.billVote.deleteMany({ where: { billId } });
    const rows = votes
      .filter((v) => v.representativeName && v.position)
      .map((v) => {
        const voteDate =
          v.voteDate instanceof Date
            ? v.voteDate
            : new Date(v.voteDate as unknown as string);
        return {
          billId,
          representativeId:
            this.resolveRepByName(v.representativeName!, repIndex) ?? null,
          representativeName: v.representativeName!,
          chamber: v.chamber,
          voteDate,
          position: v.position,
          motionText: v.motionText ?? null,
          sourceUrl,
        };
      });
    if (rows.length > 0) {
      await this.db.billVote.createMany({ data: rows, skipDuplicates: true });
    }
  }

  // ─── Civics sync helpers ──────────────────────────────────────────────────────

  /**
   * The civics crawl (`crawlInScope`), on the network lane. Bill discovery
   * takes its `urls`; civics also takes the bytes it fetched, so a page is
   * fetched once per run.
   */
  private async crawlCivicsUrls(
    ds: DataSourceConfig,
    registeredHosts: Set<string>,
  ): Promise<CivicsCrawl> {
    return crawlInScope({
      seed: ds.url,
      depth: ds.crawlDepth ?? 0,
      maxPages: ds.crawlMaxPages ?? 20,
      registeredHosts,
      concurrency: networkLaneConcurrency(),
      fetch: (url) => this.fetchUrlBytes(url, DataType.CIVICS),
      logger: this.logger,
    });
  }

  /** Throttled + retried byte fetch, with the shared options (see below). */
  private fetchUrlBytes(
    url: string,
    dataType: DataType,
  ): Promise<FetchedBytes> {
    return fetchBytesWithRetry(url, this.fetchOptions(dataType));
  }

  /**
   * Throttled + retried HTML fetch. Wraps `fetchTextWithRetry` from
   * `./resilient-fetch` so all per-bill / per-page fetches honor the
   * shared per-host gap and back off on 5xx / 429 / timeouts before
   * giving up. See opuspopuli#730.
   *
   * @param dataType - The metric label for the fetch. Bills is the default
   *   because every other caller is a bills path; civics passes its own, or
   *   its fetch time is booked to bills (K1 attribution step).
   */
  private async fetchUrlText(
    url: string,
    dataType: DataType = DataType.BILLS,
  ): Promise<string> {
    return fetchTextWithRetry(url, this.fetchOptions(dataType));
  }

  /** The throttle, retry and metrics every page fetch here shares. */
  private fetchOptions(dataType: DataType): FetchTextOptions {
    return {
      timeoutMs: 20_000,
      throttle: this.hostRateLimiter,
      logger: this.logger,
      metrics: this.metrics,
      dataType,
    };
  }

  /**
   * Delegates to @opuspopuli/common. This was a private copy, byte-identical to
   * a second copy on the unused (since deleted) HttpFetcherService — two definitions of what the
   * model sees. The eval harness needs this exact implementation too (#1324), so
   * it now lives in one place that a package can import.
   */
  private htmlToReadableText(html: string): string {
    return htmlToReadableText(html);
  }
}

/**
 * Where a state's county figures are filed: its counties by two-letter code,
 * its own row under its two-digit FIPS. A county or federal plugin has no
 * state row to file, so it can't sync county statistics.
 */
export function statisticsScopeOf(
  info: { stateCode?: string; fipsCode?: string } | undefined,
): { stateCode: string; stateFips: string } {
  const stateCode = info?.stateCode;
  const fips = info?.fipsCode;
  if (
    stateCode &&
    /^[A-Z]{2}$/.test(stateCode) &&
    fips &&
    /^\d{2}$/.test(fips)
  ) {
    return { stateCode, stateFips: fips };
  }
  throw new Error(
    `County statistics sync needs a state region's stateCode and two-digit fipsCode, not "${stateCode ?? ''}" / "${fips ?? ''}"`,
  );
}

/**
 * Where a region's elections are filed (#1496): a state (two-digit FIPS) files
 * statewide elections; a county (five digits) files its own, under its state.
 */
export function electionScopeOf(fipsCode: string | undefined): {
  stateFips: string;
  fips: string | null;
} {
  if (fipsCode && /^\d{2}$/.test(fipsCode)) {
    return { stateFips: fipsCode, fips: null };
  }
  if (fipsCode && /^\d{5}$/.test(fipsCode)) {
    return { stateFips: fipsCode.slice(0, 2), fips: fipsCode };
  }
  throw new Error(
    `Election calendar sync needs a state or county fipsCode to file its elections, not "${fipsCode ?? ''}"`,
  );
}
