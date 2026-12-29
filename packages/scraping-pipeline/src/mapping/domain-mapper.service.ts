/**
 * Domain Mapper Service
 *
 * Maps raw extracted records to typed domain models
 * (Proposition, Meeting, Representative).
 * Validates with Zod schemas and handles type coercion.
 */

import { Injectable, Logger } from "@nestjs/common";
import { z } from "zod";
import { detectSummaryEcho } from "./summary-echo.js";
import { PUBINFO_SCHEMAS } from "./pubinfo-schemas.js";
import { zonedWallClockToISO } from "../extraction/composite-template.js";
import {
  DataType,
  PropositionStatus,
  CommitteeType,
  type ElectionDate,
  type Proposition,
  type Meeting,
  type Representative,
  type Committee,
  type Contribution,
  type Expenditure,
  type IndependentExpenditure,
  type CommitteeMeasureFiling,
  type CvrFiling,
  type FilingSummary,
  type PubinfoRow,
  pubinfoTableOf,
  type RawExtractionResult,
  type ExtractionResult,
  type DataSourceConfig,
  type SelectorFailure,
} from "@opuspopuli/common";

/**
 * Per-map() collection of Zod schema rejections (#966 W1).
 *
 * Only genuine schema failures count here — intentional drops (meetings
 * without any identity, CVR2 rows without a ballot link) are filtering,
 * not drift, and must not feed the heal loop.
 */
/**
 * Samples of `issues` kept for the selector-repair agent (#966).
 *
 * Only the first 10 DISTINCT entries are ever surfaced, so an unbounded array
 * bought nothing and cost everything at scale: `EXPN_CD` rejects ~9.0M of its
 * 16.1M rows, which is ~9M strings retained for ten to be read. The tally
 * below is what actually answers "why", so this only has to hold a sample.
 */
const ISSUE_SAMPLE_CAP = 200;

/** Most reject reasons to name in the summary, highest count first. */
const TOP_REJECT_REASONS = 5;

interface MappingDiagnostics {
  schemaRejects: number;
  issues: string[];
  /**
   * `field: message` -> how many records failed that way (#991).
   *
   * The reasons were always collected and never counted, so a run that
   * dropped more than half its source reported a handful of distinct
   * messages and no magnitudes. Diagnosing #991 therefore meant downloading
   * a 1.6 GB archive and re-implementing the validator to count by hand —
   * which produced `date blank: 5,232,951` and `payeeName blank: 3,811,692`,
   * two nearly-disjoint causes where the issue had hypothesised one. Both
   * numbers were available to the run that dropped them.
   *
   * Bounded by the schema's shape rather than the row count: a field can only
   * fail in so many ways, so this is a few dozen entries at most.
   */
  rejectReasons: Map<string, number>;
  /**
   * Title-echo findings (#1219).
   *
   * Kept SEPARATE from `issues`, which is only ever surfaced when
   * `schemaRejects > 0` — a title echo is a perfectly valid record by the
   * schema, so routing these through `issues` meant they were reported only
   * when some unrelated record happened to fail validation, and swallowed
   * otherwise. The issue asks for a pipeline warning rather than a silent
   * write; this is the field that delivers one.
   */
  summaryEchoes: string[];
}

@Injectable()
export class DomainMapperService {
  private readonly logger = new Logger(DomainMapperService.name);

  /**
   * Map raw extraction results to typed civic data.
   *
   * @param raw - Raw extraction result
   * @param source - Data source config (for category/context)
   * @returns Typed extraction result
   */
  map<T>(
    raw: RawExtractionResult,
    source: DataSourceConfig,
  ): ExtractionResult<T> {
    const startTime = Date.now();
    const warnings = [...raw.warnings];
    const errors = [...raw.errors];
    const items: T[] = [];
    const diagnostics: MappingDiagnostics = {
      schemaRejects: 0,
      rejectReasons: new Map(),
      issues: [],
      summaryEchoes: [],
    };

    for (let i = 0; i < raw.items.length; i++) {
      try {
        const mapped = this.mapItem(raw.items[i], source, diagnostics);
        if (mapped) {
          items.push(mapped as T);
        }
      } catch (error) {
        warnings.push(
          `Item ${i}: mapping failed — ${(error as Error).message}`,
        );
      }
    }

    const selectorFailures = this.buildSelectorFailures(
      raw,
      source,
      diagnostics,
      warnings,
    );

    return {
      items,
      manifestVersion: 0, // Set by pipeline orchestrator
      success: items.length > 0,
      warnings,
      errors,
      extractionTimeMs: Date.now() - startTime,
      ...(selectorFailures.length > 0 && { selectorFailures }),
    };
  }

  /**
   * Carry the extractor's selector diagnostics through mapping and append a
   * schema_reject entry when Zod turned items away. Before #966 W1 these
   * rejections were logger.debug'd and discarded — a selector matching the
   * wrong element could drop every item without any surviving signal.
   */
  private buildSelectorFailures(
    raw: RawExtractionResult,
    source: DataSourceConfig,
    diagnostics: MappingDiagnostics,
    warnings: string[],
  ): SelectorFailure[] {
    const failures: SelectorFailure[] = [...(raw.selectorFailures ?? [])];

    if (diagnostics.summaryEchoes.length > 0) {
      warnings.push(
        `${diagnostics.summaryEchoes.length} of ${raw.items.length} ` +
          `${source.dataType} had a title-echo summary, dropped — ` +
          diagnostics.summaryEchoes[0],
      );
    }

    if (diagnostics.schemaRejects > 0 && raw.items.length > 0) {
      const schemaIssues = [...new Set(diagnostics.issues)].slice(0, 10);
      // Ranked WITH counts. The first reason alphabetically, or the first one
      // encountered, is not the one that matters — `EXPN_CD` drops 5.2M rows
      // on a blank date and 3.8M on a blank payee, and reporting either alone
      // describes a different bug than the one that happened.
      const ranked = [...diagnostics.rejectReasons.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, TOP_REJECT_REASONS)
        .map(([reason, count]) => `${reason} ×${count.toLocaleString()}`);
      const message =
        diagnostics.schemaRejects +
        "/" +
        raw.items.length +
        " extracted items rejected by the " +
        source.dataType +
        " schema";
      failures.push({
        kind: "schema_reject",
        missRatio: diagnostics.schemaRejects / raw.items.length,
        schemaIssues,
        message,
      });
      warnings.push(
        ranked.length > 0 ? `${message} — ${ranked.join("; ")}` : message,
      );
    }

    return failures;
  }

  /**
   * Validate a record against a schema, collecting Zod issues on failure.
   * The collected issues are the expected-schema-vs-actual-shape diff the
   * selector-repair agent consumes (#966).
   */
  private parseOrCollect<S extends z.ZodType>(
    schema: S,
    record: unknown,
    label: string,
    diag: MappingDiagnostics,
  ): z.infer<S> | null {
    const result = schema.safeParse(record);
    if (result.success) {
      return result.data;
    }
    this.logger.debug(label + " validation failed: " + result.error.message);
    diag.schemaRejects++;
    for (const issue of result.error.issues) {
      const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
      const reason = label + "." + path + ": " + issue.message;
      diag.rejectReasons.set(reason, (diag.rejectReasons.get(reason) ?? 0) + 1);
      // Sample only. The tally above carries the magnitudes.
      if (diag.issues.length < ISSUE_SAMPLE_CAP) diag.issues.push(reason);
    }
    return null;
  }

  private mapItem(
    record: Record<string, unknown>,
    source: DataSourceConfig,
    diag: MappingDiagnostics,
  ):
    | Proposition
    | Meeting
    | Representative
    | Committee
    | Contribution
    | Expenditure
    | IndependentExpenditure
    | CommitteeMeasureFiling
    | CvrFiling
    | FilingSummary
    | PubinfoRow
    | ElectionDate
    | null {
    switch (source.dataType) {
      case DataType.PROPOSITIONS:
        return this.mapProposition(record, diag);
      case DataType.MEETINGS:
        return this.mapMeeting(record, diag, source);
      case DataType.REPRESENTATIVES:
        return this.mapRepresentative(record, diag, source.category);
      case DataType.CAMPAIGN_FINANCE:
        return this.mapCampaignFinanceItem(record, diag, source.category);
      case DataType.BILLS:
        return this.mapPubinfoRow(record, diag, source.category);
      case DataType.ELECTION_DATES:
        return this.mapElectionDate(record, diag, source.url);
      default:
        return null;
    }
  }

  /**
   * One election from its key-dates page (#1496). The dates arrive as the
   * page writes them and become calendar days here: `date_parse` would make
   * an instant in the server's zone, and would read a range's last day as if
   * it were the deadline. The table's election day must agree with the
   * page's heading, so a manifest that picked the wrong row is refused
   * rather than written.
   */
  private mapElectionDate(
    record: Record<string, unknown>,
    diag: MappingDiagnostics,
    pageUrl: string,
  ): ElectionDate | null {
    const parsed = this.parseOrCollect(
      ElectionDateSchema,
      record,
      "ElectionDate",
      diag,
    );
    if (!parsed) return null;
    const { electionDay: _checked, ...election } = parsed;
    return { ...election, sourceUrl: election.sourceUrl ?? pageUrl };
  }

  /**
   * A bulk bills row: one table of the pubinfo export, named by the source's
   * `pubinfo:<TABLE>` category (`bills-phase-b.md`, D10). A bills source of
   * any other kind is a page source, which does not come through here.
   */
  private mapPubinfoRow(
    record: Record<string, unknown>,
    diag: MappingDiagnostics,
    category?: string,
  ): PubinfoRow | null {
    const table = pubinfoTableOf(category);
    if (!table) return null;
    return this.parseOrCollect(
      PUBINFO_SCHEMAS[table],
      { ...record, table },
      table,
      diag,
    );
  }

  /**
   * Route campaign finance records to the correct sub-mapper based on category.
   */
  private mapCampaignFinanceItem(
    record: Record<string, unknown>,
    diag: MappingDiagnostics,
    category?: string,
  ):
    | Committee
    | Contribution
    | Expenditure
    | IndependentExpenditure
    | CommitteeMeasureFiling
    | CvrFiling
    | FilingSummary
    | null {
    const cat = (category ?? "").toLowerCase();

    // CVR2 / Form 410 ballot-measure declarations MUST be checked before the
    // generic "committee" branch: the CA source category is "CAL-ACCESS
    // Committee Positions", which also contains "committee" and would
    // otherwise misroute to mapCommittee and be rejected for having no `name`
    // — the reason cvr2_filings sat at 0 and no committee→measure link ever
    // formed (#936).
    if (cat.includes("summar")) {
      // SMRY_CD Form 460 summary lines — the committee's own reported totals,
      // which reconciliation compares the itemized detail against (#992). No
      // other category contains "summar", so this branch steals from none.
      return this.mapFilingSummary(record, diag);
    } else if (cat.includes("committee position") || cat.includes("cvr2")) {
      return this.mapCommitteeMeasureFiling(record, diag);
    } else if (cat.includes("cover page")) {
      // Form 496 cover pages (CVR_CAMPAIGN_DISCLOSURE_CD, FORM_TYPE=F496).
      // Checked before the "committee"/"independent" branches: the category is
      // "CAL-ACCESS IE Cover Pages" and must route to the cvr_filings map the IE
      // linker joins S496 line items against, not to a committee/IE row (#955).
      return this.mapCvrFiling(record, diag);
    } else if (cat.includes("independent") || cat.includes("s496")) {
      return this.mapIndependentExpenditure(record, diag);
    } else if (cat.includes("committee")) {
      return this.mapCommittee(record, diag);
    } else if (cat.includes("expenditure")) {
      return this.mapExpenditure(record, diag);
    } else if (cat.includes("contribution")) {
      return this.mapContribution(record, diag);
    }

    // Default: try contribution (most common campaign finance record type)
    return this.mapContribution(record, diag);
  }

  private mapProposition(
    record: Record<string, unknown>,
    diag: MappingDiagnostics,
  ): Proposition | null {
    // The CA SOS qualified-ballot-measures page emits each measure as an
    // anchor whose href points to the bill PDF. The regions config
    // extracts that href as `detailUrl`, but the proposition domain
    // type stores it as `sourceUrl`. Map across so the field lands.
    const enriched: Record<string, unknown> = {
      ...record,
      sourceUrl: record.sourceUrl ?? record.detailUrl,
    };

    // Title-echo lint (#1219). A `summary` that is the title repeated plus
    // scraper furniture carries no information the title does not, but it
    // LOOKS like content — which is why 52 of 64 production rows held one
    // unnoticed, and why 25-0004A1 and 25-0005A1 embedded to the same vector.
    //
    // Dropped, not just warned about. An echo is strictly worse than an absent
    // summary: absent is visible and recoverable, an echo silently degrades
    // every embedding computed from it. The AG's real summary now arrives via
    // summaryUrl, so there is nothing legitimate to lose here.
    const echo = detectSummaryEcho(
      typeof enriched.title === "string" ? enriched.title : undefined,
      typeof enriched.summary === "string" ? enriched.summary : undefined,
    );
    if (echo.isEcho) {
      diag.summaryEchoes.push(
        `Proposition ${String(enriched.externalId ?? "?")}: summary is a title ` +
          `echo (${echo.substanceChars} chars of substance after the title) — ` +
          `dropped. Expected the Attorney General's title-and-summary via ` +
          `summaryUrl.`,
      );
      enriched.summary = undefined;
    }

    return this.parseOrCollect(
      PropositionSchema,
      enriched,
      "Proposition",
      diag,
    );
  }

  private mapMeeting(
    record: Record<string, unknown>,
    diag: MappingDiagnostics,
    source: Pick<DataSourceConfig, "url" | "category" | "timezone">,
  ): Meeting | null {
    const { category, timezone } = source;
    const title = typeof record.title === "string" ? record.title : undefined;
    const body =
      typeof record.body === "string" ? record.body : (category ?? "Unknown");
    const { scheduledAt, idDate } = readScheduledAt(
      record.scheduledAt,
      timezone,
    );
    const rawExternalId =
      typeof record.externalId === "string" ? record.externalId : undefined;

    // Reject items where the LLM extracted nothing useful — neither an
    // externalId nor a title. Without these, no synthesized externalId
    // is unique (the prior fallback "{category}--" generated literal
    // garbage rows like `senate--` / `Untitled Meeting` / `1970-01-01`
    // when the senate-daily-file extraction failed).
    if (!rawExternalId && !title) {
      this.logger.debug(
        `Meeting rejected: no externalId and no title (category=${category ?? "?"})`,
      );
      return null;
    }

    const externalId = composeMeetingExternalId({
      rawExternalId,
      title,
      scheduledAt: idDate,
      body,
    });

    if (!externalId) {
      this.logger.debug(
        `Meeting rejected: could not compose a non-empty externalId (title=${title ?? "?"}, scheduledAt=${scheduledAt ?? "?"})`,
      );
      return null;
    }

    return this.parseOrCollect(
      MeetingSchema,
      {
        ...record,
        body,
        externalId,
        ...(scheduledAt !== undefined && { scheduledAt }),
        // The page the row came from (meetings-phase-b.md §3): the source's
        // key URL, never a value the record carries, and not the dated fetch
        // URL, which changes daily while the page does not.
        sourceUrl: source.url,
      },
      "Meeting",
      diag,
    );
  }

  private mapRepresentative(
    record: Record<string, unknown>,
    diag: MappingDiagnostics,
    category?: string,
  ): Representative | null {
    // Inject chamber from category if not in record
    const enriched = {
      ...record,
      chamber: record.chamber ?? category ?? "Unknown",
    };

    return this.parseOrCollect(
      RepresentativeSchema,
      enriched,
      "Representative",
      diag,
    );
  }

  private mapCommittee(
    record: Record<string, unknown>,
    diag: MappingDiagnostics,
  ): Committee | null {
    return this.parseOrCollect(CommitteeSchema, record, "Committee", diag);
  }

  private mapCommitteeMeasureFiling(
    record: Record<string, unknown>,
    diag: MappingDiagnostics,
  ): CommitteeMeasureFiling | null {
    const filing = this.parseOrCollect(
      CommitteeMeasureFilingSchema,
      record,
      "CommitteeMeasureFiling",
      diag,
    );
    if (!filing) {
      return null;
    }
    // Most CVR2 rows are non-ballot entity declarations. Only ballot-measure
    // declarations (a ballotName or ballotNumber) are useful — the
    // proposition-finance-linker resolves by those — so drop the rest here
    // rather than persisting noise the linker would skip anyway. #936.
    if (!filing.ballotName && !filing.ballotNumber) {
      return null;
    }
    return filing;
  }

  private mapContribution(
    record: Record<string, unknown>,
    diag: MappingDiagnostics,
  ): Contribution | null {
    // Combine first/last name fields if donorName not already set
    const enriched = { ...record };
    if (
      !enriched.donorName &&
      (enriched.donorLastName || enriched.donorFirstName)
    ) {
      const last = (enriched.donorLastName as string) ?? "";
      const first = (enriched.donorFirstName as string) ?? "";
      enriched.donorName = first ? `${last}, ${first}`.trim() : last;
    }

    return this.parseOrCollect(
      ContributionSchema,
      enriched,
      "Contribution",
      diag,
    );
  }

  private mapExpenditure(
    record: Record<string, unknown>,
    diag: MappingDiagnostics,
  ): Expenditure | null {
    return this.parseOrCollect(ExpenditureSchema, record, "Expenditure", diag);
  }

  private mapIndependentExpenditure(
    record: Record<string, unknown>,
    diag: MappingDiagnostics,
  ): IndependentExpenditure | null {
    return this.parseOrCollect(
      IndependentExpenditureSchema,
      record,
      "IndependentExpenditure",
      diag,
    );
  }

  private mapCvrFiling(
    record: Record<string, unknown>,
    diag: MappingDiagnostics,
  ): CvrFiling | null {
    // The config maps FILING_ID -> filingId; the sync upserts cvr_filings by
    // externalId, so key each cover page by its FILING_ID (one row per filing).
    const enriched = {
      ...record,
      externalId: record.externalId ?? record.filingId,
    };
    return this.parseOrCollect(CvrFilingSchema, enriched, "CvrFiling", diag);
  }

  private mapFilingSummary(
    record: Record<string, unknown>,
    diag: MappingDiagnostics,
  ): FilingSummary | null {
    return this.parseOrCollect(
      FilingSummarySchema,
      record,
      "FilingSummary",
      diag,
    );
  }
}

// ============================================
// Zod Schemas for Domain Models
// ============================================

/**
 * Parse dates from multiple formats, accepting null/undefined.
 * Returns Date or undefined (never throws on null).
 */
function parseFlexibleDate(val: unknown): Date | undefined {
  if (val === null || val === undefined) return undefined;
  if (val instanceof Date) return val;
  const str = String(val).trim();
  if (!str) return undefined;

  // Try standard ISO date parsing first (2025-01-15, 2025-01-15T00:00:00Z)
  const standard = new Date(str);
  if (!Number.isNaN(standard.getTime()) && str.length > 8) return standard;

  // 8-digit formats: try MMDDYYYY first (CAL-ACCESS), then YYYYMMDD (FEC)
  if (/^\d{8}$/.test(str)) {
    const mm = str.slice(0, 2);
    const dd = str.slice(2, 4);
    const yyyy = str.slice(4, 8);
    const calAccess = new Date(`${yyyy}-${mm}-${dd}`);
    if (!Number.isNaN(calAccess.getTime()) && Number(mm) <= 12)
      return calAccess;

    const fecYyyy = str.slice(0, 4);
    const fecMm = str.slice(4, 6);
    const fecDd = str.slice(6, 8);
    const fec = new Date(`${fecYyyy}-${fecMm}-${fecDd}`);
    if (!Number.isNaN(fec.getTime())) return fec;
  }

  // US format: MM/DD/YYYY
  if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(str)) {
    const [mm, dd, yyyy] = str.split("/");
    const parsed = new Date(
      `${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`,
    );
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }

  return undefined;
}

/** Zod schema for required date fields (rejects null/empty) */
const coerceFlexibleDate = z
  .unknown()
  .transform(parseFlexibleDate)
  .pipe(z.date({ message: "Invalid date format" }));

/**
 * Blank → absent. Present-but-unparseable → REJECT (#991).
 *
 * `coerceFlexibleDateOptional` cannot serve this: it pipes
 * `parseFlexibleDate` into `z.date().optional()`, so a malformed value and a
 * blank one both arrive as `undefined` and both are accepted. The row then
 * reports "no date reported by the filer" when the filer DID report one we
 * could not read — a false statement about someone's filing, which is worse
 * than the rejection it replaces.
 *
 * Missing data and conflicting data are different claims and must not collapse
 * into one. Zero non-blank `EXPN_DATE` values in the 2026-10-12 archive are
 * unparseable, so this rejects nothing today; it exists so that the day
 * CAL-ACCESS emits a malformed date, we say so instead of mislabelling it.
 */
const coerceBlankableDate = z
  .unknown()
  .transform((val, ctx) => {
    if (val === null || val === undefined) return undefined;
    if (String(val).trim() === "") return undefined;

    const parsed = parseFlexibleDate(val);
    if (parsed === undefined) {
      // Same message as the required path, so the #991 reject tally keeps
      // grouping these together.
      ctx.addIssue({
        code: "custom",
        message: "Invalid date format",
      });
      return z.NEVER;
    }
    return parsed;
  })
  .pipe(z.date().optional())
  // zod 4: a pipe is optional only on its OUTSIDE — without this an absent
  // key is "expected nonoptional", where zod 3 let it through.
  .optional();
// `.pipe` closes a hole the required path got from `z.date()` for free:
// `parseFlexibleDate` returns a `Date` unchanged when handed one, including
// `new Date("garbage")` — an Invalid Date instance, whose `getTime()` is NaN
// and which Postgres cannot store. Unreachable from the TSV path, where every
// value is a string, so this is a latent hole rather than a live bug.

/** Zod schema for optional date fields (null/empty → undefined) */
const coerceFlexibleDateOptional = z
  .unknown()
  .transform(parseFlexibleDate)
  .pipe(z.date().optional())
  // zod 4: optional on the outside, or an absent key (a blank cell from the
  // bulk handler) is rejected.
  .optional();

/**
 * Clean a CA SOS qualified-ballot-measures anchor text down to the bare
 * descriptive title.
 *
 * The SOS page emits each measure as one anchor of the form:
 *
 *   `ACA 13 (Ward) Voting thresholds. (Res. Ch. 176, 2023) (PDF)`
 *
 * which has four glued-on parts beyond the actual title:
 *  1. The leading `<MEASURE_ID>` (already extracted as externalId).
 *  2. The author parenthetical `(Ward)`.
 *  3. A trailing chapter-info parenthetical `(Res. Ch. 176, 2023)`.
 *  4. A `(PDF)` document-format suffix.
 *
 * Region-config hint #29 in `california.json` deliberately captures the
 * full anchor text and leaves cleanup to the consumer ("title: ... .
 * Cleanup is the consumer's job; do NOT add a transform"). A previous
 * attempt to push cleanup into a regex_replace transform broke the
 * pipeline (the manifest fanned out into mismatched groups). This is
 * the consumer side of that contract.
 *
 * Examples:
 *   `"ACA 13 (Ward) Voting thresholds. (Res. Ch. 176, 2023) (PDF)"`
 *     → `"Voting thresholds"`
 *   `"SB 42 (Umberg) Political Reform Act of 1974: public campaign financing. (Ch. 245, 2025) (PDF)"`
 *     → `"Political Reform Act of 1974: public campaign financing"`
 *   `"SCA 1 (Newman) Elections: recall of state officers. (Res. Ch. 204, 2024) (PDF)"`
 *     → `"Elections: recall of state officers"`
 *
 * If the input doesn't match the expected shape (e.g. titles already
 * cleaned upstream, or a future SOS layout change), returns the input
 * trimmed — never empty.
 */
/**
 * Strip a single trailing balanced parenthetical group (and any whitespace
 * preceding it) from a string. Returns the original string when no such
 * group exists.
 *
 * Uses imperative paren-matching instead of regex to avoid Sonar's
 * ReDoS heuristic, which flags any pattern combining `\s*` with `[^)]*`
 * because those character classes overlap (`\s` is a subset of `[^)]`)
 * — even though the actual match has no ambiguous positions and runs
 * in linear time. Each call here is strictly O(n).
 */
function stripTrailingParenGroup(s: string): string | null {
  const trimmed = s.trimEnd();
  if (!trimmed.endsWith(")")) return null;

  // Walk backward from the closing `)` to find the matching `(`,
  // accounting for nesting (real titles don't use nested parens but
  // costs nothing to handle them correctly).
  let depth = 1;
  let i = trimmed.length - 2;
  while (i >= 0 && depth > 0) {
    if (trimmed[i] === ")") depth++;
    else if (trimmed[i] === "(") depth--;
    i--;
  }
  if (depth !== 0) return null;

  // i + 1 is the position of the opening `(`. Slice everything before
  // it, then trim trailing whitespace that preceded the parenthetical.
  return trimmed.slice(0, i + 1).trimEnd();
}

export function cleanPropositionTitle(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return trimmed;

  // Strip leading "<MEASURE_ID> (<author>) ". Quantifier character
  // classes are disjoint here (`[A-Z]`, `\d`, `\s`, `[^)]` only after
  // the literal `(`), the pattern is anchored at `^`, and each `*`/`+`
  // operates on a single-shot greedy match — no ambiguous match
  // positions for the regex engine to backtrack across.
  let cleaned = trimmed.replace(/^[A-Z]+\s*\d+\s*\([^)]*\)\s*/, "");

  // Strip trailing parentheticals one at a time. Imperative scan in
  // {@link stripTrailingParenGroup} avoids the regex-based ReDoS
  // heuristic and is strictly O(n) per call, with at most O(n / 2)
  // calls (each strip removes at least two chars: `()`).
  let next = stripTrailingParenGroup(cleaned);
  while (next !== null) {
    cleaned = next;
    next = stripTrailingParenGroup(cleaned);
  }

  // Strip a single trailing period that was the original end-of-title
  // punctuation in the SOS anchor.
  if (cleaned.endsWith(".")) {
    cleaned = cleaned.slice(0, -1);
  }

  cleaned = cleaned.trim();

  // Defensive: if cleanup produced an empty string (the input was just
  // a measure id + parentheticals with no descriptor), fall back to
  // the trimmed input so the downstream `min(1)` validator doesn't
  // reject the row.
  return cleaned || trimmed;
}

const PropositionSchema = z
  .object({
    externalId: z.string().min(1),
    title: z.string().min(1).transform(cleanPropositionTitle),
    summary: z.string().default(""),
    fullText: z.string().optional(),
    /**
     * Normalised before validation, because a rejected batch is a SILENT
     * batch (opuspopuli#1219).
     *
     * Production evidence, 2026-09-14: the California AG source extracted 46
     * measures, fetched 44 Attorney General summaries successfully, and then
     * lost all 46 to `Invalid enum value ... received 'active'`. The manifest
     * asked for a constant `pending`, but the rule carries
     * `extractionMethod: "text"` with no selector, so the extractor scrapes
     * container text from a page titled "Active Measures" and `defaultValue`
     * never applies. That source had been rejecting 100% of its items since
     * August without anyone noticing.
     *
     * The manifest hint already says, in capitals, not to emit 'active'. A
     * hint is a request to a language model; it is not a guarantee, and this
     * one has now been ignored across multiple manifest generations. So the
     * vocabulary is reconciled HERE, where it is deterministic, rather than
     * hoping the next regeneration complies.
     *
     * Only unambiguous synonyms are mapped. Anything genuinely unknown still
     * fails validation — that is a real signal about a changed source, and
     * swallowing it would trade one silent failure for another.
     */
    status: z
      .preprocess(normalisePropositionStatus, z.nativeEnum(PropositionStatus))
      .default(PropositionStatus.PENDING),
    electionDate: coerceFlexibleDateOptional,
    sourceUrl: z
      .string()
      .url()
      .nullable()
      .transform((v) => v ?? undefined)
      .optional(),
  })
  // NO backfill from title (#1219).
  //
  // This used to read `summary: data.summary || data.title`, present since the
  // pipeline's first commit. It is a second, independent source of the title
  // echo: any measure whose summary failed to extract got the title written
  // into the field instead, which then embedded as the title twice and looked
  // like content to every reader downstream.
  //
  // An empty summary is the honest representation of "not extracted". It costs
  // nothing at embedding time — `embeddingSource` joins title and summary, so
  // an empty one yields the title alone, which is exactly what the row
  // actually knows.
  .transform((data) => ({ ...data }));

/**
 * Map source vocabulary onto the PropositionStatus enum.
 *
 * "active" is the one that has actually cost us — the AG's list page is titled
 * "Active Measures", and an initiative on it is circulating for signatures,
 * i.e. exactly `pending`.
 *
 * ── Only where the civic meaning is unambiguous ──────────────────────────
 *
 * `passed` is a claim that VOTERS APPROVED A MEASURE. Nothing reaches it by
 * synonym, because every plausible candidate is a trap:
 *
 *   qualified  A measure that has "qualified for the ballot" has NOT passed —
 *              it is awaiting a vote. Mapping it to `passed` would tell a
 *              citizen a measure carried when nobody has voted on it yet. The
 *              enum has no on-the-ballot state, and `pending` is the honest
 *              approximation.
 *   approved   Ambiguous: approved FOR CIRCULATION by the AG, or approved BY
 *              VOTERS? Opposite ends of the lifecycle. Not mapped at all.
 *   rejected   Ambiguous the same way — rejected by the AG before circulating,
 *              or rejected at the polls. Not mapped.
 *
 * An unmapped value still fails validation, which is the correct outcome: a
 * source using vocabulary we have not read is real signal, and a wrong civic
 * claim is far worse than a rejected batch.
 */
function normalisePropositionStatus(value: unknown): unknown {
  if (typeof value !== "string") return value;

  const key = value.trim().toLowerCase();
  const synonyms: Record<string, PropositionStatus> = {
    // Circulating for signatures, or on the ballot awaiting a vote.
    active: PropositionStatus.PENDING,
    circulating: PropositionStatus.PENDING,
    qualified: PropositionStatus.PENDING,
    pending: PropositionStatus.PENDING,
    // Decided at the polls.
    defeated: PropositionStatus.FAILED,
    failed: PropositionStatus.FAILED,
    passed: PropositionStatus.PASSED,
    withdrawn: PropositionStatus.WITHDRAWN,
  };

  return synonyms[key] ?? value;
}

/**
 * Slugify a string for use in a composed externalId — lowercase, ASCII
 * alphanumeric runs joined by hyphens, leading/trailing hyphens stripped.
 * Returns "" for empty / non-printable input so callers can detect
 * "nothing to slugify."
 */
function slugify(value: string): string {
  return value
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-") // NOSONAR: single char-class with `+`, no backtracking trap
    .replaceAll(/^-+|-+$/g, ""); // NOSONAR: alternation of two anchored `-+` runs, linear time
}

/**
 * Detect whether a string looks like a bare date — no committee/title
 * prefix, just `MM/DD/YY`, `MM/DD/YYYY`, or `YYYY-MM-DD`.
 *
 * The CA Assembly daily-file extractor occasionally emits the meeting
 * date as the externalId (LLM didn't follow the
 * `assembly-{committee}-{YYYY-MM-DD}` hint). When several committees
 * meet on the same day, those rows collide on upsert and silently
 * deduplicate — 22 extracted, 9 stored.
 */
function isBareDate(value: string): boolean {
  return (
    /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(value) ||
    /^\d{4}-\d{2}-\d{2}$/.test(value)
  );
}

/**
 * Does the externalId look structured enough to trust verbatim?
 *
 * Two acceptable shapes:
 *   - Contains a date-like substring (`...YYYY-MM-DD...` or `...MM/DD/YY...`)
 *     → almost certainly composite (e.g. `assembly-rules-2026-05-04`).
 *   - At least two non-empty segments separated by hyphens or underscores
 *     (e.g. `MTG-001`, `ca-assembly-30`) → upstream-stable opaque ID.
 *
 * Untrusted shapes:
 *   - Bare token like `Rules` (the LLM-failure case this exists to catch):
 *     same committee across all dates would collapse onto one row.
 *   - Bare date like `05/04/26` (already caught by `isBareDate`): multiple
 *     committees on the same day would collapse.
 */
function looksLikeCompositeId(value: string): boolean {
  const hasDate =
    /\d{4}-\d{2}-\d{2}/.test(value) || /\d{1,2}\/\d{1,2}\/\d{2,4}/.test(value);
  if (hasDate) return true;
  const segments = value.split(/[-_]/).filter((s) => s.length > 0);
  return segments.length >= 2;
}

/**
 * An ISO timestamp ending in `Z` or an offset: the value is already an
 * instant. Anchored to the whole ISO shape, because a bare trailing
 * `-hh:mm` also ends a naive time RANGE ("2026-10-29 9:00-11:00"), which read
 * as an offset would store a 9 a.m. hearing at 1 p.m. Pacific.
 */
const HAS_ZONE_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * A meeting's `scheduledAt`, and the date to build its id from.
 *
 * A value with no zone ("2026-10-29 5pm", composed from a page's date and
 * time cells) is wall-clock time where the source publishes, so it is read in
 * the source's zone. Handed to `new Date()` it would be read in the
 * container's (UTC), and a 5 p.m. Pacific hearing would be stored seven hours
 * early. A naive value this cannot parse becomes an empty string, so the
 * schema rejects the row and the reason is counted.
 *
 * The id takes the date as printed, `YYYY-MM-DD`, whichever form the value
 * came in, so a manifest that switches between `date_parse` and a composite
 * does not file the same hearing under two ids. For a naive value that is its
 * first ten characters, taken before conversion: 5 p.m. Pacific on Oct 29 is
 * Oct 30 in UTC. For a zoned value it is also the first ten: `date_parse`
 * emits the printed date at UTC midnight. (A true instant only comes from an
 * API composite, and those sources carry their own ids.)
 *
 * With no zone known, the value and its id are left as they always were.
 */
function readScheduledAt(
  value: unknown,
  timeZone?: string,
): { scheduledAt?: string; idDate?: string } {
  if (typeof value !== "string") return {};
  if (!timeZone) return { scheduledAt: value, idDate: value };
  const trimmed = value.trim();
  if (HAS_ZONE_RE.test(trimmed)) {
    return { scheduledAt: value, idDate: trimmed.slice(0, 10) };
  }
  const instant = zonedWallClockToISO(trimmed, timeZone);
  if (!instant) return { scheduledAt: "", idDate: value };
  return { scheduledAt: instant, idDate: trimmed.slice(0, 10) };
}

/**
 * Build a meeting externalId from whatever fields the LLM gave us.
 *
 * Cases:
 *   1. Caller passed an externalId AND it doesn't look like a bare date —
 *      use it verbatim.
 *   2. Caller passed an externalId that IS a bare date AND we have title
 *      + body — recompose `{body-slug}-{title-slug}-{date}` so collisions
 *      across committees on the same date can't dedup-and-overwrite.
 *   3. No externalId — synthesize `{body-slug}-{title-slug}-{date}` from
 *      whatever we have. If components are empty, returns undefined and
 *      the caller rejects the item.
 *
 * Returns undefined when the result would be a degenerate stub like
 * `senate--` (literally what the previous fallback produced when the
 * Senate PDF extraction failed entirely).
 */
function composeMeetingExternalId(input: {
  rawExternalId?: string;
  title?: string;
  scheduledAt?: string;
  body?: string;
}): string | undefined {
  const { rawExternalId, title, scheduledAt, body } = input;
  // Trust the raw value only when it looks like a real composite ID
  // and isn't *only* a date. Otherwise the LLM either gave us a bare
  // date (same-day committees collapse) or a bare committee name
  // (same-committee meetings across dates collapse onto one row).
  // Both modes are documented sync regressions.
  if (
    rawExternalId &&
    looksLikeCompositeId(rawExternalId) &&
    !isBareDate(rawExternalId)
  ) {
    return rawExternalId;
  }
  // Recomposing a unique id requires BOTH body and title — without one
  // of them, multiple same-day meetings collide on upsert. The "Unknown"
  // body default + missing title produces an id like `unknown-05/04/26`
  // that defeats the whole point of recomposing.
  if (!title || !body) return undefined;
  const titleSlug = slugify(title.slice(0, 50));
  const bodySlug = slugify(body);
  if (!titleSlug || !bodySlug) return undefined;
  // Use the raw value as the date segment only when it actually looks
  // like a date (the bare-date LLM failure mode). Otherwise (bare
  // committee name, etc.) fall through to scheduledAt — using a non-
  // date raw value would produce the same composed ID across multiple
  // dates and re-collapse the rows we're trying to keep distinct.
  const dateSegment =
    rawExternalId && isBareDate(rawExternalId)
      ? rawExternalId
      : (scheduledAt ?? "");
  if (!dateSegment) return undefined;
  return `${bodySlug}-${titleSlug}-${dateSegment}`;
}

/**
 * Pull a single string out of the LLM-extracted value, which the
 * `structured` extraction method can deliver as a string, an array of
 * strings, or an array of `{href}` / `{url}` / `{value}` objects (one
 * per anchor in the cell).
 *
 * 35 of 36 Assembly meetings on 2026-06-07 were rejected because the
 * `agendaUrl` cell had multiple links and zod refused the array shape.
 */
function coerceFirstString(v: unknown): string | undefined {
  if (typeof v === "string") return v.trim() || undefined;
  if (!Array.isArray(v)) return undefined;
  for (const el of v) {
    if (typeof el === "string" && el.trim()) return el.trim();
    if (el && typeof el === "object") {
      const obj = el as Record<string, unknown>;
      const candidate = obj.href ?? obj.url ?? obj.value;
      if (typeof candidate === "string" && candidate.trim())
        return candidate.trim();
    }
  }
  return undefined;
}

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

/**
 * A calendar day as a page writes it ("November 3, 2026", a footnote mark
 * allowed) or as `YYYY-MM-DD`, to `YYYY-MM-DD`. Null for anything else, a
 * range or an impossible day included.
 */
export function calendarDayOf(text: string): string | null {
  const clean = text.replace(/\s+/g, " ").trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
  const written = /^([A-Za-z]+) (\d{1,2}), ?(\d{4})\**$/.exec(clean);
  let year: number;
  let month: number;
  let day: number;
  if (iso) {
    [year, month, day] = [Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])];
  } else if (written) {
    year = Number(written[3]);
    month = MONTHS.indexOf(written[1].toLowerCase());
    day = Number(written[2]);
  } else {
    return null;
  }
  const date = new Date(Date.UTC(year, month, day));
  if (month < 0 || date.getUTCMonth() !== month || date.getUTCDate() !== day) {
    return null;
  }
  return date.toISOString().slice(0, 10);
}

const calendarDay = z.string().transform((value, ctx) => {
  const day = calendarDayOf(value);
  if (!day) {
    ctx.addIssue({
      code: "custom",
      message: `not a single calendar day: "${value}"`,
    });
    return z.NEVER;
  }
  return day;
});

const ElectionDateSchema = z
  .object({
    name: z.string().trim().min(1),
    kind: z.string().trim().toLowerCase().min(1),
    date: calendarDay,
    electionDay: calendarDay,
    registrationDeadline: calendarDay,
    vbmRequestDeadline: calendarDay.optional(),
    sourceUrl: z.string().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.electionDay !== value.date) {
      ctx.addIssue({
        code: "custom",
        path: ["electionDay"],
        message: `the table's election day ${value.electionDay} disagrees with ${value.date}`,
      });
    }
  });

const MeetingSchema = z.object({
  externalId: z.string().min(1),
  title: z
    .string()
    .nullable()
    .transform((v) => v ?? "Untitled Meeting")
    .default("Untitled Meeting"),
  body: z.string().default("Unknown"),
  scheduledAt: z.coerce.date(),
  location: z.preprocess(coerceFirstString, z.string().optional()),
  agendaUrl: z.preprocess(coerceFirstString, z.string().optional()),
  videoUrl: z.preprocess(coerceFirstString, z.string().optional()),
  minutes: z.preprocess(coerceFirstString, z.string().optional()),
  sourceUrl: z.string().optional(),
});

const partyTransform = (val: string | undefined) => {
  if (!val) return "Unknown";
  const cleaned = val.toUpperCase().replace(/[()]/g, "").trim();
  if (cleaned === "D" || cleaned === "DEMOCRAT" || cleaned === "DEMOCRATIC")
    return "Democratic";
  if (cleaned === "R" || cleaned === "REPUBLICAN") return "Republican";
  if (cleaned === "I" || cleaned === "INDEPENDENT") return "Independent";
  return val;
};

/** `ca-{chamber-slug}-{digits}`, the canonical form before #1641. */
// Chamber segments start with a letter and the district with a digit, so
// there is one way to match: no backtracking between them.
const LEGACY_CANONICAL_REP_ID =
  /^ca-([a-z][a-z0-9]*(?:-[a-z][a-z0-9]*)*-\d+)$/i;

/**
 * Canonicalize a representative's externalId to a stable form:
 *   {chamber}-{district-digits}, which the sync then region-qualifies
 *
 * The scraping pipeline produces externalId from whatever the manifest
 * extracts — typically a URL path like "/assemblymembers/22" or an
 * absolute URL like "https://www.assembly.ca.gov/assemblymembers/22".
 * These forms drift across Cheerio/scraper versions, so storing the raw
 * value means the same rep gets upserted under different IDs → duplicate
 * rows. This transform extracts the numeric district portion and builds
 * a canonical ID that's stable regardless of scrape output format.
 */
function canonicalizeRepresentativeId(
  rawId: string,
  chamber: string | undefined,
): string {
  // The form this function produced before #1641, "ca-assembly-22", reads as
  // the form it produces now, so an echoed or stored old id keys the same row
  // as its URL. Kept verbatim it would be qualified to
  // "california-ca-assembly-22" beside "california-assembly-22": the #1386
  // duplicate. The #1641 migration rewrites stored ids the same way.
  const legacy = LEGACY_CANONICAL_REP_ID.exec(rawId);
  if (legacy) return legacy[1].toLowerCase();

  // An id carrying no URL punctuation is already a stable key minted by a
  // region plugin — "sonoma-district-1", for instance. Re-keying it under the
  // ACTIVE plugin's prefix is what duplicated every Sonoma supervisor
  // (#1386): the derived "ca-board of supervisors-1" missed the upsert key
  // and INSERTED a second identity for the same person, each with its own
  // generated biography and claims.
  //
  // This function exists to normalise URL-DERIVED ids, which is what its
  // docblock describes ("/assemblymembers/22", absolute URLs). An id that was
  // never a URL is not drifting and must not be rewritten. A bare number is
  // the exception — it carries no namespace, so it still needs one.
  if (!/[/.]/.test(rawId) && !/^\d+$/.test(rawId)) {
    return rawId;
  }

  // Find all digit runs and take the last one. Linear time; avoids the
  // negative-lookahead pattern (e.g. /(\d+)(?!.*\d)/) which is super-linear
  // due to backtracking and flagged by static analysis as a ReDoS risk.
  const digits = rawId.match(/\d+/g)?.at(-1);
  if (!digits) return rawId; // fall back to raw — validation will flag it
  // Slugified, not merely lowercased: a chamber like "Board of Supervisors"
  // otherwise puts SPACES in a database key, which is how
  // "ca-board of supervisors-1" came to exist.
  // No region here: the sync qualifies every id with the region it is
  // syncing (#1641). This used to hard-code "ca-", which named one state in
  // core and gave every county's District 1 the same key.
  const normalizedChamber = slugify(chamber ?? "unknown") || "unknown";
  return `${normalizedChamber}-${digits}`;
}

const RepresentativeSchema = z
  .object({
    externalId: z.string().min(1),
    name: z.string().min(1),
    chamber: z.string().default("Unknown"),
    district: z.string().default("Unknown"),
    party: z.string().transform(partyTransform).default("Unknown"),
    photoUrl: z.string().optional(),
    contactInfo: z
      .object({
        email: z.string().email().optional(),
        website: z.string().optional(),
        offices: z
          .array(
            z.object({
              name: z.string(),
              address: z.string().optional(),
              phone: z.string().optional(),
              fax: z.string().optional(),
            }),
          )
          .optional(),
      })
      .optional(),
    committees: z
      .array(
        z.object({
          name: z.string(),
          role: z.string().optional(),
          url: z.string().optional(),
        }),
      )
      .optional(),
    bio: z.string().optional(),
  })
  .transform((rep) => ({
    ...rep,
    externalId: canonicalizeRepresentativeId(rep.externalId, rep.chamber),
  }));

// ============================================
// Zod Schemas for Campaign Finance Models
// ============================================

const supportOpposeTransform = (val: string | undefined) => {
  if (!val) return undefined;
  const upper = val.toUpperCase();
  if (upper === "S" || upper === "SUPPORT") return "support" as const;
  if (upper === "O" || upper === "OPPOSE") return "oppose" as const;
  return undefined;
};

const donorTypeTransform = (val: string | undefined) => {
  if (!val) return "other" as const;
  const upper = val.toUpperCase();
  if (upper === "IND") return "individual" as const;
  if (upper === "COM") return "committee" as const;
  if (upper === "PTY") return "party" as const;
  if (upper === "SCC") return "individual" as const; // small contributor → individual
  if (upper === "OTH") return "other" as const;
  return "other" as const;
};

// FEC (CMTE_TP) + CAL-ACCESS (CMTTE_TYPE) committee-type codes → CommitteeType
// (#940). Without this, roster records carry raw codes that z.nativeEnum would
// reject — dropping the whole committee — so everything defaulted to OTHER.
// An already-canonical value (e.g. "candidate") passes through unchanged.
const committeeTypeTransform = (val: string | undefined): CommitteeType => {
  if (!val) return CommitteeType.OTHER;
  const lower = val.toLowerCase().trim();
  if ((Object.values(CommitteeType) as string[]).includes(lower)) {
    return lower as CommitteeType;
  }
  switch (val.toUpperCase().trim()) {
    // FEC CMTE_TP
    case "P": // presidential
    case "H": // house
    case "S": // senate
      return CommitteeType.CANDIDATE;
    case "N": // non-qualified PAC
    case "Q": // qualified PAC
    case "V": // hybrid PAC (non-qualified)
    case "W": // hybrid PAC (qualified)
      return CommitteeType.PAC;
    case "O": // super PAC (independent-expenditure-only)
    case "U": // single-candidate super PAC
      return CommitteeType.SUPER_PAC;
    case "X": // party (non-qualified)
    case "Y": // party (qualified)
    case "Z": // national party organization
      return CommitteeType.PARTY;
    // CAL-ACCESS CMTTE_TYPE
    case "CTL": // controlled (candidate-controlled)
    case "CAO": // candidate/officeholder
      return CommitteeType.CANDIDATE;
    case "BMC": // ballot-measure committee
      return CommitteeType.BALLOT_MEASURE;
    case "RCP": // recipient committee
    case "GPC": // general-purpose committee
      return CommitteeType.PAC;
    case "PTY": // political party
      return CommitteeType.PARTY;
    default:
      return CommitteeType.OTHER;
  }
};

const CommitteeSchema = z.object({
  externalId: z.string().min(1),
  name: z.string().min(1),
  type: z
    .string()
    .optional()
    .transform((v) => committeeTypeTransform(v)),
  candidateName: z.string().optional(),
  candidateOffice: z.string().optional(),
  propositionId: z.string().optional(),
  party: z.string().optional(),
  status: z.enum(["active", "terminated"]).default("active"),
  sourceSystem: z.enum(["cal_access", "fec"]),
  sourceUrl: z.string().optional(),
});

/**
 * sha256 of the raw export line, stamped by `BulkDownloadHandler` (#1277).
 *
 * Declared on every schema whose table stores it, because `z.object` strips
 * undeclared keys: until this was declared the hash never reached a row
 * (`docs/plans/campaign-finance-phase-b.md`, F3), and the per-row skip reads
 * it back.
 */
const sourceRecordHash = z.string().length(64).optional();

/**
 * Parse dates from multiple formats:
 * - ISO: 2025-01-15
 * - US: 01/15/2025
 * - CAL-ACCESS: 01152025 (MMDDYYYY, no delimiters)
 * - FEC: 20250115 (YYYYMMDD)
 */
const ContributionSchema = z.object({
  externalId: z.string().min(1),
  // Optional: RCPT_CD line items carry no filer — its CMTE_ID is the
  // *contributor*. The recipient is resolved post-sync by joining
  // filingId -> the campaign-disclosure cover page (#980), the same shape
  // IndependentExpenditureSchema has used since #955.
  committeeId: z.string().min(1).optional(),
  filingId: z.string().min(1).optional(),
  // Coerced to a number so max() orders correctly downstream: AMEND_ID reaches
  // 10, and '10' < '9' as text would make the wrong version look latest (#992).
  amendId: z.coerce.number().int().optional(),
  // RCPT_CD's FORM_TYPE is the SCHEDULE letter, not the filing's form. 'A' is
  // monetary contributions (F460 line 1), which is the only schedule
  // reconciliation may sum against that line — 'C', 'I', 'F496P3' and 'F401A'
  // rows also live in this file and summing them all falsely flags 29% of
  // filings as over-counting (#992).
  scheduleCode: z.string().min(1).optional(),
  donorName: z.string().min(1),
  donorType: z.string().transform(donorTypeTransform).default("other"),
  donorEmployer: z
    .string()
    .nullable()
    .transform((v) => v ?? undefined)
    .optional(),
  donorOccupation: z
    .string()
    .nullable()
    .transform((v) => v ?? undefined)
    .optional(),
  donorCity: z
    .string()
    .nullable()
    .transform((v) => v ?? undefined)
    .optional(),
  donorState: z
    .string()
    .nullable()
    .transform((v) => v ?? undefined)
    .optional(),
  donorZip: z
    .string()
    .nullable()
    .transform((v) => v ?? undefined)
    .optional(),
  amount: z.coerce.number(),
  date: coerceFlexibleDate,
  electionType: z.string().optional(),
  contributionType: z.string().optional(),
  sourceSystem: z.enum(["cal_access", "fec"]),
  sourceRecordHash,
});

const ExpenditureSchema = z
  .object({
    externalId: z.string().min(1),
    // Optional for the same reason as ContributionSchema: EXPN_CD's CMTE_ID is
    // the *payee*, so the spender comes from the cover page via filingId (#980).
    committeeId: z.string().min(1).optional(),
    filingId: z.string().min(1).optional(),
    /// See ContributionSchema.amendId (#992).
    amendId: z.coerce.number().int().optional(),
    /// See ContributionSchema.scheduleCode. 'E' is payments made (F460 line 6);
    /// 'D' is a MEMO schedule restating E entries, so the two must not be summed.
    scheduleCode: z.string().min(1).optional(),
    /// Nullable (#991). CAL-ACCESS leaves PAYEE_NAML blank on 3,811,692 of
    /// 16,061,732 EXPN_CD rows, carrying $2.11B; `min(1)` rejected every one.
    /// An expenditure with no payee label still has an amount, a filing and a
    /// committee, so the money is admitted and the gap disclosed.
    payeeName: z
      .string()
      .nullable()
      .transform((v) => (v && v.trim() !== "" ? v : undefined))
      .optional(),
    amount: z.coerce.number(),
    /// Nullable (#991). Blank EXPN_DATE on 5,232,951 rows carrying $9.75B.
    /// Zero non-blank dates are unparseable, so this admits blanks only — a
    /// malformed date still fails, which is the behaviour worth keeping.
    date: coerceBlankableDate,
    purposeDescription: z
      .string()
      .nullable()
      .transform((v) => v ?? undefined)
      .optional(),
    expenditureCode: z
      .string()
      .nullable()
      .transform((v) => v ?? undefined)
      .optional(),
    candidateName: z
      .string()
      .nullable()
      .transform((v) => v ?? undefined)
      .optional(),
    propositionTitle: z
      .string()
      .nullable()
      .transform((v) => v ?? undefined)
      .optional(),
    // Transient gating field — extracted from CalAccess BAL_NUM, used to
    // decide whether `propositionTitle` is real or filer noise (#633),
    // then dropped from the output below. The DB has no `ballotNumber`
    // column on Expenditure; don't add one without a separate plan.
    ballotNumber: z
      .string()
      .nullable()
      .transform((v) => (v ? v.trim() : undefined))
      .optional(),
    supportOrOppose: z
      .string()
      .nullable()
      .optional()
      .transform((val) => (val ? supportOpposeTransform(val) : undefined)),
    sourceSystem: z.enum(["cal_access", "fec"]),
    sourceRecordHash,
  })
  // Drop `propositionTitle` when the row carries no `BAL_NUM`. CalAccess
  // filers misuse the BAL_NAME field to stuff committee names, party
  // names, city names, etc. on non-ballot-measure expenditures; real
  // ballot-measure rows always carry both. This is the same gate the
  // proposition-finance-linker already applies to CVR2 rows ("ballotName/
  // ballotNumber being non-empty"). Strip `ballotNumber` itself so it
  // doesn't leak into downstream consumers expecting the persisted shape.
  .transform(({ ballotNumber, ...rest }) => ({
    ...rest,
    propositionTitle: ballotNumber ? rest.propositionTitle : undefined,
    // `payeeName` is restated EXPLICITLY, and this line is load-bearing
    // (#991). `sortCampaignFinanceItems` discriminates on field PRESENCE —
    // expenditures are `"payeeName" in rec && "amount" in rec` — because the
    // bulk TSVs carry no type tag. The bulk handler only sets a key for a
    // non-blank cell (`if (val) record[targetField] = val`), and Zod emits
    // only keys it saw, so without this a blank PAYEE_NAML produces a record
    // with NO `payeeName` key: it validates, then matches no route, and is
    // discarded with no counted reject. All 3,811,692 rows / $2.11B that
    // making this column nullable exists to admit would be lost one stage
    // later than before, and less visibly. Spreading `rest` is not enough —
    // an absent key stays absent. Assigning it sets the key to `undefined`,
    // which Prisma writes as NULL on create.
    payeeName: rest.payeeName,
  }));

const IndependentExpenditureSchema = z.object({
  externalId: z.string().min(1),
  // Optional: S496_CD line items carry no committee — resolved post-sync by
  // IndependentExpenditureLinkerService via filingId -> Form 496 cover page (#955).
  committeeId: z.string().min(1).optional(),
  filingId: z.string().min(1).optional(),
  /// See ContributionSchema.amendId (#992). S496 amendments restate their
  /// lines, so supersession needs it here too (regions#97).
  amendId: z.coerce.number().int().optional(),
  committeeName: z
    .string()
    .nullable()
    .transform((v) => v ?? "Unknown")
    .default("Unknown"),
  candidateName: z
    .string()
    .nullable()
    .transform((v) => v ?? undefined)
    .optional(),
  propositionTitle: z
    .string()
    .nullable()
    .transform((v) => v ?? undefined)
    .optional(),
  supportOrOppose: z
    .string()
    .nullable()
    .optional()
    // Absent/blank is "support"; an unrecognised code rejects the row. No
    // .default(): zod 4 also applies one when the transform's output is
    // undefined, which would turn an unknown code into a support claim.
    .transform((val, ctx) => {
      if (!val) return "support" as const;
      const position = supportOpposeTransform(val);
      if (position) return position;
      ctx.addIssue({
        code: "custom",
        message: "Unrecognised support/oppose code",
      });
      return z.NEVER;
    }),
  amount: z.coerce.number(),
  date: coerceFlexibleDate,
  electionDate: coerceFlexibleDateOptional,
  description: z
    .string()
    .nullable()
    .transform((v) => v ?? undefined)
    .optional(),
  sourceSystem: z.enum(["cal_access", "fec"]),
  sourceRecordHash,
});

// Form 496 cover page (CVR_CAMPAIGN_DISCLOSURE_CD, FORM_TYPE=F496). externalId
// keys the cvr_filings upsert (= FILING_ID); filingId is the join key S496 line
// items resolve against; filerId resolves to a committee. Target fields
// (candidate/measure + support/oppose) attribute the IE downstream (#955).
const CvrFilingSchema = z.object({
  externalId: z.string().min(1),
  filingId: z.string().min(1),
  filerId: z.string().min(1),
  candidateName: z
    .string()
    .nullable()
    .transform((v) => v ?? undefined)
    .optional(),
  candidateOffice: z
    .string()
    .nullable()
    .transform((v) => v ?? undefined)
    .optional(),
  propositionTitle: z
    .string()
    .nullable()
    .transform((v) => v ?? undefined)
    .optional(),
  supportOrOppose: z
    .string()
    .nullable()
    .optional()
    .transform((val) => (val ? supportOpposeTransform(val) : undefined)),
  sourceSystem: z.enum(["cal_access", "fec"]),
  sourceRecordHash,
});

// SMRY_CD Form 460 summary line (#992) — one numbered line of the totals a
// committee reports for itself. externalId comes from the config's composite
// key (FILING_ID:AMEND_ID:FORM_TYPE:LINE_ITEM), which keeps AMEND_ID *in* the
// identity: unlike RCPT_CD/EXPN_CD detail, each amendment's summary is a
// distinct fact, and reconciliation compares against the latest one.
//
// The amounts are optional because the bulk handler omits empty cells, and a
// blank column on the form is genuinely absent rather than zero. They are not
// clamped: negatives are real corrections and refunds.
const FilingSummarySchema = z.object({
  externalId: z.string().min(1),
  filingId: z.string().min(1),
  amendId: z.coerce.number().int().optional(),
  formType: z.string().min(1),
  // String, not a number: F460 alone uses 47 distinct LINE_ITEM values and not
  // all of them are numeric.
  lineItem: z.string().min(1),
  amountA: z.coerce.number().optional(),
  amountB: z.coerce.number().optional(),
  amountC: z.coerce.number().optional(),
  sourceSystem: z.enum(["cal_access", "fec"]),
  sourceRecordHash,
});

// CVR2 / Form 410 ballot-measure declaration (#936). externalId + filingId are
// required; ballot fields are optional at the schema level, but
// mapCommitteeMeasureFiling drops any row carrying neither a ballotName nor a
// ballotNumber — only ballot-measure declarations are useful for the
// proposition-finance-linker, which resolves by ballotName/ballotNumber.
const CommitteeMeasureFilingSchema = z.object({
  externalId: z.string().min(1),
  filingId: z.string().min(1),
  /// See ContributionSchema.amendId (#992, regions#97).
  amendId: z.coerce.number().int().optional(),
  ballotName: z
    .string()
    .nullable()
    .transform((v) => v ?? undefined)
    .optional(),
  ballotNumber: z
    .string()
    .nullable()
    .transform((v) => v ?? undefined)
    .optional(),
  ballotJurisdiction: z
    .string()
    .nullable()
    .transform((v) => v ?? undefined)
    .optional(),
  supportOrOppose: z
    .string()
    .nullable()
    .optional()
    .transform((val) => (val ? supportOpposeTransform(val) : undefined)),
  sourceSystem: z.enum(["cal_access", "fec"]),
  sourceRecordHash,
});
