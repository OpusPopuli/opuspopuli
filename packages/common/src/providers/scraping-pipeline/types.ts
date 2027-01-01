/**
 * Scraping Pipeline Types
 *
 * Types for AI-derived structural manifests that describe
 * how to extract structured data from web pages.
 *
 * The pipeline uses a "schema-on-read" pattern where AI analyzes
 * website structure to produce versioned extraction rules, rather
 * than relying on hardcoded CSS selectors.
 */

import type { DataType } from "../region/types.js";
import type { BulkDownloadScope } from "../../utils/bulk-download-scope.js";

// ============================================
// ARCHIVE INGEST OPTIONS
// ============================================

/**
 * Per-run overrides for `pdf_archive` ingestion (daily-journals /
 * weekly-histories). Threaded from the `syncRegionData` mutation down to
 * {@link MinutesIngestHandler} so an operator can trigger a historical
 * backfill from the API instead of editing region config or hand-deleting
 * watermark rows. See region-worker backfill controls.
 */
export interface ArchiveIngestOptions {
  /**
   * Overrides `pdfArchive.maxNew` for this run — how many archive documents
   * (PDFs) to ingest. Each document is dense (~140 legislative actions), so a
   * larger value means a heavier, longer sync. Falls back to the source
   * config's `maxNew` (default 10) when unset.
   */
  maxDocuments?: number;
  /**
   * When true, the archive walk ignores the stored ingestion watermark for
   * this run and re-processes from the top (bounded by `maxDocuments`). Item
   * upserts are idempotent; the watermark still advances normally afterward.
   */
  resetWatermark?: boolean;
}

/**
 * Options for one `execute` run (#1387).
 *
 * Extends `ArchiveIngestOptions` rather than widening it: that type is
 * specifically about archive/PDF ingest — how many documents, whether to
 * ignore the watermark — and a generic item cap does not belong there.
 */
export interface PipelineExecuteOptions extends ArchiveIngestOptions {
  /**
   * Cap on items carried into the detail-crawl phase, applied PER SOURCE.
   *
   * Applied before fetching, not after, because the cost this bounds is
   * external HTTP requests: a `maxReps: 5` smoke test previously performed
   * 120 detail fetches plus 80 secondary `/biography` fetches with retries
   * against two government sites, because the cap only reached bio
   * generation.
   *
   * Per source, not per sync: Assembly and Senate are separate data sources,
   * so a sync-wide cap would leave one chamber unexercised. 5 means "up to 5
   * per chamber" — 10 for California, with both source shapes actually
   * exercised.
   *
   * Unset means no cap. This adds a bound; it does not introduce a default.
   */
  maxItems?: number;
  /**
   * Shares one download of a bulk export between the sources that read it
   * (`docs/plans/campaign-finance-phase-b.md`, D4). Opened and closed by the
   * caller looping over those sources; unset, each source downloads its own.
   */
  bulkDownloads?: BulkDownloadScope;
}

/**
 * What a bulk handler tells the batch consumer about each batch
 * (`docs/plans/campaign-finance-phase-b.md`, D1 and D3).
 */
export interface BulkBatchContext {
  /**
   * True when this source's last completed import ran under the same import
   * key. A row whose stored line hash equals the incoming line's is then
   * unchanged, and may be skipped. False means write every row.
   */
  skipUnchanged: boolean;
}

/**
 * Receives each batch a pipeline streams, with the bulk handler's context when
 * there is one. Typed on every hop from the handler to the sync, so a wrapper
 * that drops the context fails to compile rather than quietly turning the skip
 * off.
 */
export type BatchCallback<T> = (
  items: T[],
  context?: BulkBatchContext,
) => Promise<void>;

// ============================================
// STRUCTURAL MANIFEST
// ============================================

/**
 * A structural manifest describes how to extract a specific type
 * of content from a specific URL. Derived by AI analysis.
 */
export interface StructuralManifest {
  /** Unique identifier */
  id: string;
  /** Region this manifest belongs to */
  regionId: string;
  /** The URL this manifest describes */
  sourceUrl: string;
  /** What data type this extracts */
  dataType: DataType;
  /** Version number (incremented on re-analysis) */
  version: number;
  /** SHA-256 hash of the HTML structure (stripped of content) */
  structureHash: string;
  /** SHA-256 hash of the analysis prompt that produced this manifest */
  promptHash: string;
  /**
   * Hash of the data-source fields the analysis prompt was given
   * (`manifestConfigHash`). Undefined on a manifest saved before the config
   * axis existed, which is stamped on its next use rather than re-derived.
   */
  configHash?: string;
  /** The extraction rules derived by AI */
  extractionRules: ExtractionRuleSet;
  /** Confidence score from the AI analysis (0.0-1.0) */
  confidence: number;
  /** Number of successful extractions using this manifest */
  successCount: number;
  /** Number of failed extractions using this manifest */
  failureCount: number;
  /** Item count from the last successful extraction — baseline for count-drift self-heal (#911) */
  lastItemCount?: number;
  /** Whether this is the active manifest for this (regionId, sourceUrl, dataType) */
  isActive: boolean;
  /** LLM provider used for analysis */
  llmProvider?: string;
  /** LLM model used for analysis */
  llmModel?: string;
  /** Tokens consumed during analysis */
  llmTokensUsed?: number;
  /** Time spent on analysis in milliseconds */
  analysisTimeMs?: number;
  /** When this manifest was created */
  createdAt: Date;
  /** When this manifest was last successfully used */
  lastUsedAt?: Date;
  /** When the source structure was last checked */
  lastCheckedAt?: Date;
}

// ============================================
// EXTRACTION RULES
// ============================================

/**
 * A set of extraction rules for a single page/data-type combination.
 * This is the core output of AI structural analysis.
 */
export interface ExtractionRuleSet {
  /** CSS selector for the element containing all items */
  containerSelector: string;
  /** CSS selector for each individual item within the container */
  itemSelector: string;
  /** Field mappings: how to extract each field from an item */
  fieldMappings: FieldMapping[];
  /** Optional: how to handle pagination */
  pagination?: PaginationRule;
  /** Optional: preprocessing steps before extraction */
  preprocessing?: PreprocessingStep[];
  /** Free-form notes from the AI about the page structure */
  analysisNotes?: string;
}

/**
 * Mapping from a CSS selector path to a domain model field.
 */
export interface FieldMapping {
  /** The target field name (e.g., "title", "district", "scheduledAt") */
  fieldName: string;
  /** CSS selector relative to the item element */
  selector: string;
  /** What to extract from the selected element */
  extractionMethod: ExtractionMethod;
  /** For 'attribute' method: which attribute (e.g., 'href', 'src') */
  attribute?: string;
  /** For 'regex' method: the pattern to apply to the extracted text */
  regexPattern?: string;
  /** For 'regex' method: which capture group to use (default: 1) */
  regexGroup?: number;
  /** Optional transform to apply after extraction */
  transform?: FieldTransform;
  /** Whether this field is required (extraction fails if missing) */
  required: boolean;
  /** Default value if extraction yields nothing */
  defaultValue?: string;
  /** Search scope: 'item' (default) searches within the item element,
   *  'container' searches from the container element (for sibling data like headings) */
  scope?: "item" | "container";
  /**
   * Read the field from the item's nearest ancestor matching this selector,
   * instead of from the item. For a value printed once per GROUP of items:
   * a calendar that heads each day's hearings with the date, so no hearing
   * carries its own (meetings-phase-b.md). Takes precedence over `scope`. An
   * item with no such ancestor is a selector miss for this field.
   */
  closest?: string;
  /** For 'structured' method: per-child extraction config. Each value is
   *  either a string selector (legacy DSL with `_text` / `_regex:` / `|attr:`
   *  shortcuts) or a full ChildFieldConfig object that supports
   *  extractionMethod + transform. Produces an array of objects. */
  children?: Record<string, ChildFieldConfig>;
  /**
   * For 'composite' method: a template that builds this field by
   * interpolating values already extracted for the same item. No DOM
   * selector is used — `selector` is ignored.
   *
   * Placeholders are `{fieldName}`, optionally with a formatter:
   * `{fieldName:date|lower|upper|slug|trim}`. Dot paths are supported
   * (`{contactInfo.phone}`).
   *
   *   "california-sonoma-{electionDate:date}-measure-{measureLetter:lower}"
   *   → "california-sonoma-2026-11-03-measure-ab"
   *
   * Referenced fields must be declared EARLIER in `fieldMappings` — the
   * extractor resolves mappings in order. If any placeholder resolves to
   * nothing, the whole composite yields nothing (so a `required` composite
   * reports a miss rather than emitting a half-built key like
   * "california-sonoma--measure-e").
   *
   * This is the HTML-extraction counterpart of `BulkDownloadConfig.compositeKey`,
   * and exists because civic listing pages routinely carry the discriminating
   * value (an election date, a body name) once per page rather than once per
   * item — see issue #1164.
   */
  template?: string;
}

/**
 * Per-child extraction config inside a `structured` FieldMapping.
 *
 * Two equivalent forms:
 *
 * 1. **String shortcut** — terse DSL parsed by the structured extractor:
 *    - `"css-selector"` — text from descendant
 *    - `"css-selector|attr:name"` — attribute from descendant
 *    - `"_text"` — full text of the parent element
 *    - `"_regex:PATTERN"` — capture group 1 from full element text
 *
 * 2. **Object form** — when you need an extraction method that doesn't fit
 *    the shortcut (e.g., regex with non-default capture group, attribute on
 *    a specific selector with a transform applied after, etc.):
 *
 *    ```ts
 *    { selector: "p.member__address", extractionMethod: "text",
 *      transform: { type: "regex_replace", params: {...} } }
 *    ```
 *
 *    Object form supports the same shape as the top-level FieldMapping
 *    (selector + extractionMethod + attribute / regexPattern+regexGroup +
 *    transform), minus the fieldName/scope/required/defaultValue parts
 *    that don't apply at child scope.
 */
export type ChildFieldConfig =
  | string
  | {
      /** CSS selector relative to the matched element. Required for text /
       *  attribute / html. Optional for regex (defaults to the full
       *  element text). */
      selector?: string;
      /** Extraction method. Defaults to 'text' when a selector is given,
       *  'regex' when only a regexPattern is given. */
      extractionMethod?: ExtractionMethod;
      /** For extractionMethod='attribute': which attribute to read. */
      attribute?: string;
      /** For extractionMethod='regex': the pattern. */
      regexPattern?: string;
      /** For extractionMethod='regex': capture group (default: 1). */
      regexGroup?: number;
      /** Optional transform applied after extraction. */
      transform?: FieldTransform;
    };

export type ExtractionMethod =
  | "text"
  | "attribute"
  | "html"
  | "regex"
  | "constant"
  | "structured"
  | "composite";

/**
 * Post-extraction transforms for field values.
 */
export interface FieldTransform {
  type: FieldTransformType;
  /** Parameters for the transform (e.g., date format string) */
  params?: Record<string, string>;
}

export type FieldTransformType =
  | "date_parse"
  | "trim"
  | "lowercase"
  | "uppercase"
  | "strip_html"
  | "url_resolve"
  | "regex_replace"
  | "name_format";

/**
 * Rules for handling paginated content.
 */
export interface PaginationRule {
  type: "next_link" | "load_more" | "url_pattern" | "none";
  /** CSS selector for the "next page" link */
  nextSelector?: string;
  /** URL pattern with {page} placeholder */
  urlPattern?: string;
  /** Maximum pages to follow */
  maxPages: number;
}

/**
 * Preprocessing steps applied before extraction.
 */
export interface PreprocessingStep {
  type: "remove_elements" | "unwrap_elements" | "merge_tables";
  /** CSS selector for elements to process */
  selector: string;
}

// ============================================
// TEXT EXTRACTION RULES (for PDF content)
// ============================================

/**
 * Extraction rules for plain text content (PDF, logs, etc.).
 * Uses regex patterns and line-based selectors instead of CSS selectors.
 * Produced by AI structural analysis of PDF text.
 */
export interface TextExtractionRuleSet {
  /** Regex or delimiter that separates individual items in the text */
  itemDelimiter: string;
  /** Field mappings: how to extract each field from an item block */
  fieldMappings: TextFieldMapping[];
  /** Optional: lines to skip from the beginning (e.g., headers) */
  skipLines?: number;
  /** Optional: regex to identify the start of the data section */
  dataSectionStart?: string;
  /** Optional: regex to identify the end of the data section */
  dataSectionEnd?: string;
  /** Free-form notes from the AI about the text structure */
  analysisNotes?: string;
}

/**
 * Mapping from a regex pattern or line position to a domain model field.
 */
export interface TextFieldMapping {
  /** The target field name (e.g., "title", "scheduledAt") */
  fieldName: string;
  /** Regex pattern to extract the value from the item text block */
  pattern: string;
  /** Which regex capture group to use (default: 1) */
  captureGroup?: number;
  /** Whether this field is required */
  required: boolean;
  /** Default value if extraction yields nothing */
  defaultValue?: string;
  /** Optional transform to apply after extraction */
  transform?: FieldTransform;
}

// ============================================
// DECLARATIVE REGION CONFIGURATION
// ============================================

/**
 * The county figures one source supplies (#1485). Adding a figure is an entry
 * here, not a column, a service branch and a GraphQL field.
 */
export interface CountyStatisticsConfig {
  /** What the figures describe, as the source labels it: "2020–2024 ACS 5-year". */
  vintage: string;
  /** ISO `YYYY-MM-DD`: when that vintage ends or was published. Orders "latest". */
  asOf: string;
  metrics: StatisticMetricConfig[];
  /**
   * Counties this source doesn't report, and why (#1488): the State
   * Controller files San Francisco's finances as a city's, so its county
   * figures don't include it. The sync requires every other county, writes
   * no figure for these, and refuses one that turns up after all.
   */
  notCovered?: { county: string; reason: string }[];
}

/** One figure, and where each row holds it. */
export interface StatisticMetricConfig {
  /** A stable key: "median_household_income", "renter_share". */
  metric: string;
  /**
   * None of these goes below zero, and the sync refuses a negative cell as a
   * publisher's code. A signed unit (net migration) would need that guard
   * relaxed for it.
   */
  unit: "usd" | "percent" | "people" | "years" | "count";
  /** Header of the column holding it, for a `bulk.csv` source. */
  column?: string;
  /**
   * Headers of columns whose sum is the figure, in place of `column`: the
   * share of renters paying 30% or more of income is the 30–34.9% share plus
   * the 35%-or-more share. Every cell must hold a value, or the figure is
   * absent.
   */
  columns?: string[];
  /** 0-based index of the column holding it, for a `bulk.xlsx` source. */
  valueColumn?: number;
  /**
   * In a grouped sheet (`xlsx.groups`), which row of a county's group the
   * figure is read from (#1487): `total`, the county's own row (default);
   * `member`, the row `groups.memberLabel` names; `memberShare`, that row as a
   * percent of the county's.
   */
  read?: "total" | "member" | "memberShare";
  /**
   * A percent the source publishes that must equal one of its other figures
   * over another, at every place (#1489): turnout is ballots cast over
   * registered voters. Reading the wrong column passes every sum; it can't
   * pass this.
   */
  ratioOf?: { numerator: string; denominator: string };
  /** Header of its margin-of-error column (ACS), for a `bulk.csv` source. */
  marginColumn?: string;
  /**
   * The margin columns of `columns`, combined as the square root of the sum
   * of their squares (the ACS handbook's formula for a sum).
   */
  marginColumns?: string[];
  /**
   * Counties sum to the state, so the state's row must equal their sum
   * (default true). False for a median or a rate, which don't add up.
   */
  additive?: boolean;
}

/**
 * Where a meeting's agenda says how to give public comment (#1495): a
 * passage of the agenda's text, taken word for word. Labels are literal
 * text, not patterns, so a config can't match more than it names.
 */
export interface PublicCommentConfig {
  /** The label the passage starts with, kept: "PUBLIC COMMENT:". */
  from: string;
  /** The label of what follows it, not kept: "AGENDAS AND MATERIALS:". */
  to: string;
  /**
   * The language the agendas are written in (BCP 47, e.g. "en"). The passage
   * is shown word for word, so a page in another language marks it with this.
   */
  language: string;
  /**
   * Lines inside the passage that belong to the page, not the passage: a
   * page footer or a running header. Each is a regular expression matched
   * against a whole trimmed line.
   */
  dropLines?: string[];
}

/**
 * How a share of the vote becomes whole signatures (#1559): `up` never states
 * a requirement below the share; `nearest` matches an official who publishes
 * the figure rounded to the nearest signature.
 */
export type SignatureRounding = "up" | "nearest";

/** What an initiative rule's share is of, so it can be said in words. */
export type InitiativeDenominator =
  | "governor_votes"
  | "registered_voters"
  | "votes_cast";

/** A law as a reader sees it cited, with its official text. */
export interface LegalBasisConfig {
  /** As a reader sees it cited, in the region's own words. */
  citation: string;
  /** The official text. HTTPS, per the regions schema. */
  url: string;
  /**
   * The share of this source's figure a county initiative needs under the
   * law, e.g. 0.1 (#1559). Without it no requirement is computed.
   */
  share?: number;
  /** The stronger tier, where the law has one: a special election. */
  specialElectionShare?: number;
  /** Default `up`. */
  rounding?: SignatureRounding;
  /** What the share is of. Required with `share` by the regions schema. */
  denominator?: InitiativeDenominator;
}

/**
 * How a source's title-and-summary documents are worded (#1560): the
 * preamble each opens with, and the shape of a measure title. Regular
 * expressions, matched case-insensitively against whitespace-collapsed text.
 */
export interface TitleAndSummaryConfig {
  preamble: string;
  titlePattern?: string;
}

/**
 * Where the legislative digest sits in a source's detail documents (#1560).
 * Regular expressions, matched case-insensitively against
 * whitespace-collapsed text; the earliest `end` match closes the digest.
 */
export interface LegislativeDigestConfig {
  start: string;
  end: string;
}

/**
 * The state's own initiative rule (#1559), on the county-threshold source
 * whose figures, summed over the counties, are its denominator.
 */
export interface StatewideInitiativeConfig {
  citation: string;
  url: string;
  /** The share an initiative statute needs, e.g. 0.05. */
  statuteShare: number;
  /** The share a constitutional amendment needs, e.g. 0.08. */
  amendmentShare: number;
  /** Default `up`. */
  rounding?: SignatureRounding;
}

/**
 * Why a source, or one field of it, can't be read (#1600). A fixed
 * vocabulary so a reader-facing page states the obstacle in set words and
 * never shows raw error text. Each names a fact about the source, not a
 * judgement of its publisher.
 */
export const SOURCE_UNAVAILABLE_REASONS = [
  /** The site uses a browser check automated tools can't pass. */
  "browser-check",
  /** Published as scanned documents behind a search form. */
  "scanned-behind-form",
  /** Published without the dates needed to place it (e.g. on a ballot). */
  "no-dates",
  /** The source requires an account to read. */
  "login-required",
  /** No public source has been found yet. */
  "not-found",
] as const;

export type SourceUnavailableReason =
  (typeof SOURCE_UNAVAILABLE_REASONS)[number];

/** A source declared unreadable, and when that was last checked (#1600). */
export interface SourceUnavailability {
  reason: SourceUnavailableReason;
  /** The day we last confirmed it, YYYY-MM-DD. */
  checkedOn: string;
}

/**
 * Something a readable source lacks that a reader would otherwise see —
 * upcoming meetings, supervisor photos — with why (#1600).
 */
export interface SourceGap {
  /** What is missing, as a reader-facing key (e.g. "upcomingMeetings"). */
  field: string;
  reason: SourceUnavailableReason;
  checkedOn: string;
}

/** Who publishes a source, and their page for it a reader can open (#1600). */
export interface SourcePublisher {
  name: string;
  /** https, and never an API endpoint or a URL carrying credentials. */
  url: string;
}

/** Whether a sync may fetch this source: not declared unavailable (#1600). */
export function isReadableSource(
  source: Pick<DataSourceConfig, "unavailable">,
): boolean {
  return !source.unavailable;
}

/**
 * Configuration for a single data source in a declarative plugin.
 * This is what region plugin authors provide instead of scraper code.
 */
export interface DataSourceConfig {
  /** URL to fetch data from */
  url: string;
  /** What type of content this source provides */
  dataType: DataType;
  /** Natural language description of what to find/extract */
  contentGoal: string;
  /** Optional: sub-category for grouping (e.g., "Assembly", "Senate") */
  category?: string;
  /**
   * Optional: the law a figure from this source is computed under, cited
   * where the figure is shown (#1113). The region declares it, so no state's
   * law lives in the platform's code.
   */
  legalBasis?: LegalBasisConfig;
  /** The state's initiative rule, on the same county-threshold source (#1559). */
  statewideInitiative?: StatewideInitiativeConfig;
  /** How this source's title-and-summary documents are worded (#1560). */
  titleAndSummary?: TitleAndSummaryConfig;
  /** Where the digest sits in this source's detail documents (#1560). */
  legislativeDigest?: LegislativeDigestConfig;
  /**
   * Optional: which county figures a `county_statistics` source supplies
   * (#1485). The file layout stays in `bulk.csv` or `bulk.xlsx`.
   */
  statistics?: CountyStatisticsConfig;
  /**
   * Optional, on a `meetings` source: read each upcoming meeting's agenda
   * for how to give public comment (#1495).
   */
  publicComment?: PublicCommentConfig;
  /** Optional: hints to help the AI find the right content */
  hints?: string[];
  /** Optional: override rate limit for this specific source */
  rateLimitOverride?: number;
  /**
   * IANA zone for wall-clock values the source prints with no offset, such as
   * a hearing at "10/29/26 5pm". Defaults to the region's `timezone`, which the
   * declarative plugin stamps on before the pipeline runs. Set it only for a
   * source that publishes in another zone.
   */
  timezone?: string;
  /**
   * Query parameters set to a date relative to today, resolved at fetch time
   * in the source's `timezone` as `YYYY-MM-DD`. Each value is a day offset:
   * `{ "startDate": "-30d", "endDate": "+60d" }`. For a calendar that lists
   * only the dates its query names. `url` stays the key the source is cached
   * and tracked under, so the moving window does not mint a manifest per day.
   */
  dateQueryParams?: Record<string, string>;

  /** Source type determines the extraction strategy. Defaults to 'html_scrape'. */
  sourceType?: "html_scrape" | "bulk_download" | "api" | "pdf" | "pdf_archive";

  /** Configuration for bulk_download sources (ZIP/CSV/TSV files) */
  bulk?: BulkDownloadConfig;

  /** Configuration for API sources (REST endpoints with pagination) */
  api?: ApiSourceConfig;

  /** Configuration for PDF sources (text extraction + AI analysis) */
  pdf?: PdfSourceConfig;

  /** Configuration for pdf_archive sources (paginated listing of dated PDF documents) */
  pdfArchive?: PdfArchiveConfig;

  /** Detail page extraction plan: maps domain field names to CSS selectors
   *  or structured field configs for array extraction.
   *  When provided, the detail crawler uses these directly instead of AI derivation.
   *  - String values: CSS selector (supports dot notation and "|attr:href" suffix)
   *  - Object values: structured array extraction (e.g., multiple offices)
   *  An item with no `detailUrl` falls back to its `contactInfo.website` as
   *  its detail page only when this is declared (#1643). Without it, that
   *  page is an arbitrary site (a staff directory, a campaign site) and the
   *  only plan for it would be an AI guess, so such items are not crawled.
   *  An empty object, with no `secondaryDetail`, declares that the detail
   *  pages hold nothing to read: none is fetched, not even the website. */
  detailFields?: Record<string, string | StructuredFieldConfig>;

  /**
   * A second per-item page to fetch, for content the primary detail page does
   * not carry (#1383).
   *
   * Representative biographies are the motivating case: the Assembly roster
   * detail page holds committees, offices and counties, while the biography
   * lives on the member's own caucus site. Repointing `detailUrl` at the
   * biography would lose the roster fields, so this is additive.
   */
  secondaryDetail?: SecondaryDetailConfig;

  /**
   * Explicit extraction rules that bypass AI structural analysis entirely.
   * When provided, the pipeline uses these selectors directly — no LLM call,
   * no manifest generation, no self-heal loop.
   *
   * Use this when the page structure is known and stable, or when the local
   * LLM consistently generates wrong selectors for a specific site.
   */
  staticManifest?: {
    containerSelector: string;
    itemSelector: string;
    fieldMappings: FieldMapping[];
  };

  /**
   * Crawl depth from the seed `url`, used by sync handlers that walk a
   * site's link graph (currently civics — see issue #669).
   *
   *   `0` (default) — no crawl, fetch only the seed URL itself.
   *   `1`           — seed + every link on the seed page.
   *   `N`           — N hops from the seed.
   *
   * Crawling is scoped to the same host AND the same path prefix as
   * the seed (the prefix is everything up to the seed URL's last `/`).
   * Only `text/html` responses are visited; PDFs, images, and external
   * domains are ignored. The visited set prevents revisits.
   */
  crawlDepth?: number;

  /**
   * Cap on total pages a crawler will visit per sync run, regardless
   * of `crawlDepth`. Defaults to 20. Each page costs one LLM call, so
   * this bounds runtime + token spend during a crawl-based sync.
   */
  crawlMaxPages?: number;

  /**
   * Per-source override for the LLM `maxTokens` generation cap.
   * When set, supersedes the sync handler's hardcoded default for
   * any LLM call this source produces. Useful when one source needs
   * a much longer or shorter output than its siblings — e.g., the CA
   * Assembly glossary at ~150 terms easily emits 15-20k tokens, while
   * a how-a-bill-becomes-law page tops out near 5k.
   */
  llmMaxTokens?: number;

  /**
   * Per-source override for the LLM provider's per-call request
   * timeout (milliseconds). When set, supersedes the provider's
   * constructor-configured default for any LLM call this source
   * produces. Useful when a single source legitimately runs much
   * longer than the platform-wide default — e.g., civics-glossary
   * extraction on qwen3.5:9b can take 15-20 min, while bio gen
   * finishes in 2 min on the same hardware.
   */
  llmRequestTimeoutMs?: number;

  /**
   * Per-source timeout (milliseconds) for fetching the source page itself,
   * superseding the extraction provider's default (30 s). Applies to an
   * `html_scrape` source's page and to each link-discovery leaf page, which
   * inherit it; detail and secondary-detail pages keep the default. For a
   * publisher that renders a large page slowly — Alameda County's Granicus
   * archive takes ~72 s to its first byte, and every default-timeout attempt
   * aborted (#1614). Scoped to the source rather than the region because one
   * slow page should not lengthen every fetch in the region.
   */
  fetchTimeoutMs?: number;

  /**
   * Who publishes this source and the page a reader can open (#1600). An
   * API endpoint isn't a page and a host isn't a publisher; without this,
   * pages fall back to the URL's host and its origin and path.
   */
  publisher?: SourcePublisher;

  /**
   * The source can't be read, and why (#1600). Declared rather than deleted,
   * so the page can say what is missing, where we tried and what is in the
   * way. Syncs skip it: no fetch, no LLM cost.
   */
  unavailable?: SourceUnavailability;

  /** What this readable source lacks, and why (#1600). Not used by syncs. */
  gaps?: SourceGap[];

  /**
   * Bill discovery configuration. When present, the bills-ingest handler
   * fetches the seed page once, extracts bill IDs using `navLinkPattern`,
   * and constructs status and votes URLs from the supplied templates —
   * bypassing generic BFS. Required for legislature sites (e.g. CA leginfo)
   * where the search results page lists hundreds of nav links at depth 0,
   * exhausting `crawlMaxPages` before any detail pages can be discovered.
   */
  billDiscovery?: BillDiscoveryConfig;

  /**
   * Link discovery configuration. When present, `executeHtmlScrape`
   * fetches the seed page, follows each step's matching links in order,
   * and runs manifest derivation + extraction on the resulting leaf
   * pages instead of the seed. Deterministic (no LLM), scoped to the
   * seed's host, HTTPS only. Required for hub-shaped sources (e.g. a
   * registrar /elections page linking to per-election pages that link
   * to a measures list) where blind BFS wastes `crawlMaxPages` on nav
   * links before reaching the data — see issue #1164; same rationale
   * as `billDiscovery`.
   */
  linkDiscovery?: LinkDiscoveryConfig;

  /**
   * 5-field cron expression for how often this source is synced
   * (e.g. '0 2 * * *' = daily at 2 AM, '0 2 * * 0' = weekly on Sunday).
   * Omit to inherit the global daily-cron fallback. The worker applies a
   * deterministic per-source minute offset at registration time.
   */
  syncCadence?: string;
  /**
   * 5-field cron expression for a periodic full status-page sweep of all
   * bills (dataType='bills' only). Runs forceStatusRecheck=true — bypasses
   * the needsStatusRecheck flag and the sourcePublishedAt skip to catch
   * governor actions and off-session changes the journal linker can't see.
   * Per-source minute offset is applied like syncCadence. Typical:
   * '0 2 * * 0' weekly Sunday 2 AM. See opuspopuli#689.
   */
  statusScanCadence?: string;
  /**
   * Bulk bills sources: each official status value mapped to where it leaves
   * the bill. A status missing from the map keeps the stored lifecycle
   * (`bills-phase-b.md`, D11).
   */
  billStatusLifecycle?: Record<string, "active" | "enacted" | "dead">;
  /**
   * Bills only: days after its last action before an inactive bill turns
   * cold. Dead bills are cold at once (`bills-phase-b.md`, D1). Default 180.
   */
  coldAfterDays?: number;
}

/**
 * Declarative bill discovery strategy for legislature sites whose search
 * results page links to per-bill navigation hubs rather than directly to
 * bill status or votes pages.
 */
export interface BillDiscoveryConfig {
  /**
   * Regex (as a string) applied to the decoded HTML of the seed page to
   * extract bill IDs. Capture group 1 must yield the bill ID.
   * Example for CA leginfo:
   *   "/faces/billNavClient\\.xhtml\\?bill_id=([^\"&\\s]+)"
   */
  navLinkPattern: string;

  /**
   * URL path + query template for the bill status page. Use `{bill_id}`
   * as the placeholder; the service prepends the seed URL's origin.
   * Example: "/faces/billStatusClient.xhtml?bill_id={bill_id}"
   */
  statusPageTemplate: string;

  /**
   * URL path + query template for the bill votes page. Same substitution
   * rules as `statusPageTemplate`.
   * Example: "/faces/billVotesClient.xhtml?bill_id={bill_id}"
   */
  votesPageTemplate: string;

  /**
   * Optional URL path + query template for the bill text page. When set,
   * the sync fetches this page before running LLM extraction to check
   * the "Date Published" timestamp. If the stored value matches, the bill
   * is skipped — avoiding a redundant LLM call for unchanged bills.
   * Example: "/faces/billTextClient.xhtml?bill_id={bill_id}"
   */
  textPageTemplate?: string;
}

/**
 * Declarative hub navigation for `html_scrape` sources whose seed URL is
 * a multi-level hub rather than the page holding the data. The pipeline
 * fetches the seed once, follows each step's matching links in order, and
 * extracts from the pages selected by the final step.
 *
 * A step that matches zero links across every page it is applied to is a
 * pipeline error, so a site restructure fails loudly instead of yielding
 * an empty sync.
 */
export interface LinkDiscoveryConfig {
  /**
   * Ordered navigation steps from the seed page. Step 1 is applied to
   * the seed page's links; step N to the links of every page selected
   * by step N-1. Pages selected by the final step are the extraction
   * targets.
   */
  steps: LinkDiscoveryStep[];

  /**
   * Cap on total leaf pages extracted per sync run (default 5). Each
   * leaf page gets its own structural manifest and extraction pass, so
   * this bounds runtime + token spend.
   */
  maxLeafPages?: number;
}

/**
 * One navigation hop: which anchor(s) to follow on the current page.
 */
export interface LinkDiscoveryStep {
  /**
   * Regex (case-insensitive) matched against each anchor's visible text.
   * Example: "(Primary|General|Special) Election".
   */
  textPattern: string;

  /**
   * Optional regex additionally matched against the anchor's resolved
   * absolute URL. Both patterns must match when set.
   */
  hrefPattern?: string;

  /**
   * Follow only the first matching link on a page, or every matching
   * link (default 'first'). Non-final steps with 'all' fan out; the
   * `maxLeafPages` cap still bounds the walk.
   */
  select?: "first" | "all";
}

/**
 * Configuration for `sourceType: 'pdf_archive'` — a paginated listing
 * page that links to a series of dated PDF documents. Each linked PDF
 * is fetched, pdf-parsed, and stored as a `Minutes` record on the
 * consumer side. Per-document parsing (text → action records) is a
 * downstream backend pass — this block carries no parser DSL.
 *
 * Cold-start work is bounded by `maxNew` (default 10) so the first
 * sync doesn't ingest years of historical archives.
 */
export interface PdfArchiveConfig {
  /** CSS selector for PDF anchor elements on the listing page. Each match yields a candidate document. */
  linkSelector: string;
  /** Regex applied to the link href (falling back to anchor text) to extract the document's date. Capture groups depend on `dateFormat`. */
  datePattern?: string;
  /** Date format hint for interpreting `datePattern` captures. Supported: 'MMDDYY' (3 captures: month, day, two-digit year — assumed 20YY), 'YYYY-MM-DD' (3 captures), 'MM/DD/YYYY' (3 captures). */
  dateFormat?: string;
  /** Regex against the link href whose match indicates this URL is a revision. Capture group 1 is the revision sequence number. Unmatched URLs are revisionSeq=0. */
  revisionPattern?: string;
  /** Maximum number of listing pages to walk during a single sync cycle. Default: 10. */
  maxPages?: number;
  /** Hard cap on number of new documents ingested per sync cycle. Cold-start protection. Default: 10. */
  maxNew?: number;
  /** Query parameter name used to paginate the listing page (e.g. 'page'). Omitted when the listing isn't paginated. */
  paginationParam?: string;
}

/**
 * Configuration for extracting an array of structured objects from repeating HTML sections.
 * Used in detailFields for things like multiple office locations.
 */
/**
 * A second detail fetch per item, keyed off a field the PRIMARY detail
 * extraction already produced (#1383).
 *
 * Deliberately not a crawl: no link discovery, no depth, one page per item at
 * a URL already present in the data. `crawlDepth` exists for link-graph
 * walking and is scoped to civics; this is a single deterministic hop.
 */
export interface SecondaryDetailConfig {
  /**
   * Item field holding the base URL, e.g. `"contactInfo.website"`. Dot
   * notation, resolved against the item AFTER primary enrichment. An item
   * missing this field is skipped without warning — absence is normal
   * (a rep with no website is not an error).
   */
  urlFrom: string;
  /**
   * Path segment appended to that URL, e.g. `"biography"`. Joined with
   * exactly one `/` regardless of whether the base URL ends in one.
   */
  urlSuffix?: string;
  /**
   * Selectors applied to the secondary page, same shape as `detailFields`.
   *
   * These may only fill fields the primary extraction left empty — a
   * secondary page can never overwrite primary data, because the primary is
   * the authoritative roster record and a looser secondary selector
   * clobbering it would read as "the data changed" rather than "we broke it".
   */
  fields: Record<string, string | StructuredFieldConfig>;
}

export interface StructuredFieldConfig {
  /** CSS selector matching each repeating item (e.g., ".office-card") */
  selector: string;
  /** Child field selectors relative to each item (e.g., { name: "h3", phone: ".phone" }) */
  children: Record<string, string>;
  /** If true, extracts all matches as an array (default: true) */
  multiple?: boolean;
}

/**
 * Configuration for PDF extraction sources.
 * PDF text is extracted and sent to the AI prompt service for
 * one-shot structured data extraction (no manifest/CSS selectors).
 */
export interface PdfSourceConfig {
  /** Skip first N pages (e.g., skip cover page) */
  skipPages?: number;
  /** Max pages to process (undefined = all) */
  maxPages?: number;
  /** If true, the URL is a gateway page — find the first PDF link and download that */
  followPdfLink?: boolean;
}

/**
 * Configuration for bulk data download sources (ZIP archives, CSV/TSV files).
 */
/** A bulk export published under a different name each weekday. */
export interface RotatingFileConfig {
  /** File name carrying `{weekday}`, e.g. `pubinfo_daily_{weekday}.zip`. */
  name: string;
  /** Local time (HH:MM) a day's file exists from; before it, the previous day's is newest. */
  publishedAfter: string;
}

export interface BulkDownloadConfig {
  /**
   * File format.
   *
   * `xlsx` is read by `parseXlsxGrid` into a grid of cell strings and
   * interpreted by the domain handler that requested it — NOT by the generic
   * bulk path, which maps columns to fields and cannot express the official
   * spreadsheets this exists for. California's Statement of Vote carries one
   * header row of candidate names, a second of party codes, one column per
   * candidate, and a `Percent` row after every county; the figure that matters
   * is the sum across every candidate column. `BulkDownloadHandler` rejects
   * `xlsx` rather than pretending to handle it.
   *
   * `pdf` is a PDF table, read by `parsePdfGrid` into the same grid an xlsx
   * sheet gives and laid out by `xlsx` (#1489): for a publisher whose
   * certified figures exist only as a PDF. The generic bulk path refuses it.
   *
   * `json` is a JSON array of rows, the first its header, as the Census Data
   * API answers (#1486). It is read through the `csv` layout, by a domain
   * handler, exactly as a delimited file would be; the generic bulk path
   * does not read it.
   */
  format: "tsv" | "csv" | "zip_tsv" | "zip_csv" | "xlsx" | "json" | "pdf";
  /** For ZIP archives: path/glob of target file(s) within the ZIP */
  filePattern?: string;
  /** Column delimiter override (default: tab for tsv, comma for csv) */
  delimiter?: string;
  /**
   * Character that may wrap a cell, stripped from both ends (default `"`).
   * The California Legislature's pubinfo export uses a backtick.
   */
  quoteChar?: string;
  /** Literal cell value read as empty, e.g. `NULL` in the pubinfo export. */
  nullToken?: string;
  /**
   * Columns whose cell names another entry in the same ZIP holding the cell's
   * real content (pubinfo's `.lob` files). The content replaces the name, and
   * the row's `sourceRecordHash` covers the content rather than the name,
   * which is renumbered on every export (`bills-phase-b.md`, D9).
   */
  lobColumns?: string[];
  /**
   * For a publisher that rotates its export by weekday: the file fetched is
   * `name` with `{weekday}` replaced by the three-letter day (Mon..Sun) of the
   * newest file in the source's timezone, resolved against the source url
   * (the directory). The url stays the source's identity for skip and resume.
   */
  rotatingFile?: RotatingFileConfig;
  /** Number of header lines to skip */
  headerLines?: number;
  /** Explicit column headers for files without a header row (e.g., FEC bulk files) */
  headers?: string[];
  /**
   * Column name mappings: source column name → domain field name.
   *
   * Required for the delimited formats. Absent for `xlsx`, whose grid has no
   * stable column names to map — the delimited path throws if it is missing
   * rather than silently emitting unmapped rows.
   */
  columnMappings?: Record<string, string>;
  /**
   * Source columns whose values are joined (with ":") to form `externalId`,
   * for feeds where no single column is unique. Order is significant and must
   * stay stable — it defines the upsert identity, so changing it re-keys every
   * row. Takes precedence over any `externalId` in `columnMappings`.
   *
   * Empty cells are preserved as empty segments so positions never shift. If a
   * listed column is absent from the file's headers the parse throws rather
   * than emitting short keys, which would collapse distinct rows onto one
   * `externalId` and silently discard data (opuspopuli#980).
   *
   * e.g. CAL-ACCESS RCPT_CD, where TRAN_ID repeats across filings:
   * `["FILING_ID", "AMEND_ID", "LINE_ITEM", "TRAN_ID"]`
   */
  compositeKey?: string[];
  /** Filter expressions applied during parse (e.g., { "STATE": "CA" }) */
  filters?: Record<string, string>;
  /** Batch size for streaming processing (default: 10,000). Records are
   *  mapped and persisted in batches of this size to avoid OOM on large files. */
  batchSize?: number;

  /** Layout of an `xlsx` sheet, read by the domain handler that consumes it. */
  xlsx?: XlsxSheetConfig;

  /**
   * Layout of a flat delimited file read by a domain handler.
   *
   * Separate from `columnMappings`, which describes a feed the generic bulk
   * path ingests wholesale. This describes a file a domain handler reads to
   * fill in specific fields on rows it already owns.
   */
  csv?: CsvSourceLayout;
}

/**
 * How to read one flat delimited file that supplements an existing table.
 *
 * Unlike the pivot sheets `XlsxSheetConfig` describes, these files have real
 * column names and identify their rows by code rather than by display name —
 * so they are read by column, and matched by FIPS rather than by matching
 * county names between two publishers.
 */
export interface CsvSourceLayout {
  /**
   * Which figure this source supplies.
   *
   * Explicit rather than inferred from the column names, so adding a second
   * delimited source later cannot silently be mistaken for this one.
   * Required for a `county_thresholds` source; a `county_statistics` source
   * names its values per metric instead (`statistics.metrics`).
   */
  field?: "population";
  /**
   * Columns concatenated, in order, to form the FIPS code.
   *
   * The Census splits it: STATE `06` + COUNTY `057` = `06057`. Concatenating
   * beats matching on names, which requires two publishers to agree on
   * spelling forever.
   */
  fipsColumns?: string[];
  /**
   * Column naming the county, for a file with no FIPS code: matched the way
   * a spreadsheet's labels are ("Nevada" is Nevada County). Exactly one of
   * this and `fipsColumns` identifies the rows (#1488).
   */
  countyColumn?: string;
  /** Column holding the display name. Used in errors, never as the key. */
  nameColumn?: string;
  /**
   * Column holding the value. Required for a `county_thresholds` source; a
   * `county_statistics` source names one column per metric.
   */
  valueColumn?: string;
  /**
   * A row is data only if every one of these columns equals its value.
   *
   * Census county files carry state-level rows too (`SUMLEV` 040 alongside
   * 050); writing one of those as a county would put a state's population on
   * a county page and look entirely plausible.
   */
  rowFilter?: Record<string, string>;
  /**
   * Identifies the aggregate row, so the members can be reconciled against it.
   *
   * Same idea as `XlsxSheetConfig.excludeLabels`: the members must add up to
   * the total the publisher states, which is what proves the row filter kept
   * exactly the right rows. California's 58 counties sum to 39,431,263, and
   * so does the state row.
   */
  aggregateFilter?: Record<string, string>;
  /**
   * Where the state's own row is published, when it isn't in the same file:
   * the Census Data API answers a state's counties and the state itself in
   * two calls (#1486). Fetched the same way and read with the same layout,
   * it must hold exactly one row, whose FIPS columns name the state.
   */
  stateRowUrl?: string;
  /**
   * Cells meaning the publisher has no figure, e.g. the ACS's `-666666666`
   * ("too few sample observations"). An estimate reading one is absent for
   * that place; a margin reading one is stored as no margin. Matched
   * exactly: any other non-number still fails the sync.
   */
  nullTokens?: string[];
  /** Publication date of the figures, ISO `YYYY-MM-DD`. */
  asOf?: string;
}

/**
 * How to read one pivot-shaped official spreadsheet.
 *
 * Config rather than code so a second state supplies its own layout in JSON.
 * The two California sources differ only in these fields: the Statement of
 * Vote sums every candidate column, the Report of Registration reads a single
 * named one.
 */
export interface XlsxSheetConfig {
  /** 1-based worksheet number (default 1). */
  sheet?: number;
  /** Column holding the row label, e.g. the county name (default 0). */
  labelColumn?: number;
  /**
   * Removed from each label before it is matched: footnote markers such as
   * the `*` a Statement of Vote puts after some counties' names (#1489).
   * A regular expression, applied once.
   */
  labelCleanup?: string;
  /**
   * For a PDF table (`format: pdf`): how many figure columns it has. A layout
   * yielding any other number fails, rather than every index after a missing
   * column sliding one left (#1489).
   */
  columns?: number;
  /**
   * Rows whose label matches this expression are not data.
   *
   * These files interleave a `Percent` row after every county. Dropping them
   * by pattern rather than by position keeps the parse working if a future
   * vintage adds a row.
   */
  skipRowPattern?: string;
  /**
   * Labels that are aggregates rather than members, e.g. `State Totals`.
   *
   * Kept for reconciliation before being excluded from the data set — the sum
   * of the members must equal the aggregate, which is what proves the parse
   * read the right columns.
   */
  excludeLabels?: string[];
  /**
   * Sum every numeric column on the row.
   *
   * Elections Code §9118 counts votes cast for ALL candidates, not the
   * winner's total. Reading one column is the failure mode this exists to
   * make impossible to configure by accident.
   */
  sumAllValueColumns?: boolean;
  /** Read a single 0-based column instead of summing. */
  valueColumn?: number;
  /** Election year the figures describe, when the file does not say. */
  electionYear?: number;
  /**
   * The sheet lists each county's row, then the rows that make it up: the
   * Department of Finance's E-1 gives a county, its cities, then the county's
   * `Unincorporated` balance (#1487). Each group's rows must sum to its
   * county's, which is what proves the grouping was read right, and the
   * county rows sum to the state's (`excludeLabels`).
   */
  groups?: XlsxGroupsConfig;
  /** Publication date of the figures, ISO `YYYY-MM-DD`. */
  asOf?: string;
}

/** How a grouped sheet's rows belong to their county (`XlsxSheetConfig.groups`). */
export interface XlsxGroupsConfig {
  /** The row within a group a `member` metric reads, e.g. `Unincorporated`. */
  memberLabel: string;
  /**
   * A county listed with nothing under it has no cities, so its member is
   * all of it (`total`). Otherwise the sync refuses to guess.
   */
  whenNoMembers?: "total";
  /**
   * Counties that are a single consolidated city, so their member is none of
   * them: San Francisco is a city and county, listed with nothing under it,
   * exactly as a county with no cities is. The sheet can't tell the two
   * apart, so the config says which is which.
   */
  consolidated?: string[];
}

/**
 * Configuration for REST API data sources with pagination.
 */
export interface ApiSourceConfig {
  /** HTTP method (default: GET) */
  method?: "GET" | "POST";
  /** Environment variable name containing the API key */
  apiKeyEnvVar?: string;
  /**
   * Query parameter carrying the API key: FEC's `api_key`, the Census's
   * `key`. Sent in the URL despite the name, as both APIs require.
   */
  apiKeyHeader?: string;
  /** Pagination strategy */
  pagination?: ApiPaginationConfig;
  /**
   * JSON path to the items array in the response (e.g., "results" or
   * "data.items"). Defaults to "results".
   *
   * Use `"$"` when the response body IS the array — OData services such as
   * Legistar's Web API return a bare `[...]` with no envelope (#1162).
   */
  resultsPath?: string;
  /** Static query parameters appended to every request */
  queryParams?: Record<string, string>;
  /** Field name mappings: API response field → domain model field (e.g., "committee_id" → "committeeId") */
  fieldMappings?: Record<string, string>;
  /**
   * Fields built by interpolating other fields of the same record, applied
   * AFTER `fieldMappings`. Maps target field name → template.
   *
   * Uses the same `{field}` placeholder syntax and
   * `:date|lower|upper|slug|trim` formatters as the HTML extractor's
   * `composite` method (#1164), and is all-or-nothing for the same reason:
   * a missing placeholder yields no value rather than a half-built one.
   *
   *   { externalId: "sonoma-legistar-{EventId}" }
   *
   * Exists because APIs routinely split a single domain value across two
   * response fields — a meeting's date and time — which a flat key rename
   * cannot recombine (#1162).
   *
   * The object form adds `timezone`: the built string is read as wall-clock
   * time in that IANA zone and emitted as an ISO instant. Required whenever
   * the API publishes local time with no offset, because `new Date()` would
   * otherwise resolve it in the SERVER's zone — our containers run UTC, so a
   * 2:45 PM Pacific meeting would land 7 hours early.
   *
   *   { scheduledAt: { template: "{EventDate:date} {EventTime}",
   *                    timezone: "America/Los_Angeles" } }
   *   → "2026-09-03T21:45:00.000Z"
   *
   * Fields are resolved in declaration order, so a later template may
   * reference an earlier one. Reordering keys changes behaviour.
   */
  compositeFields?: Record<string, string | CompositeFieldConfig>;
  /**
   * Records to drop before mapping: raw response field → regular expression.
   * A record whose field matches is not mapped or stored (#1630).
   *
   * Patterns name the API's own fields, as the response has them: this runs
   * before `fieldMappings`. A missing field does not match. Numbers and
   * booleans are matched as their string form; objects and arrays never match.
   *
   *   { title: "^Test " }   // PrimeGov's placeholder meetings
   *
   * The run's total is reported as a warning so an over-broad pattern shows,
   * and an invalid pattern fails the source rather than matching nothing.
   */
  excludeRecords?: Record<string, string>;
  /**
   * IANA zone (e.g. "America/Los_Angeles") whose wall-clock date decides
   * `${year}` and `${previousYear}` in `url` and `queryParams` (#1630).
   *
   * Those placeholders are resolved on each request, not at plugin load,
   * so a service that runs across New Year moves on with the calendar.
   * Required when either is used: our containers run UTC, which reaches
   * January 1 at 4 PM Pacific on December 31.
   */
  timezone?: string;
}

/**
 * Object form of a `compositeFields` entry, for templates that need more than
 * the template string itself.
 */
export interface CompositeFieldConfig {
  /** `{field}` template, same syntax as the string form. */
  template: string;
  /**
   * IANA zone the built string should be read as wall-clock time in
   * (e.g. "America/Los_Angeles"). The result is an ISO-8601 instant.
   * Omit for values that are not timestamps.
   */
  timezone?: string;
}

/**
 * Pagination configuration for API sources.
 */
export interface ApiPaginationConfig {
  /** Pagination strategy type */
  type: "offset" | "cursor" | "page";
  /** Query parameter name for page/offset (e.g., "page", "offset") */
  pageParam?: string;
  /** Query parameter name for page size (e.g., "per_page", "limit") */
  limitParam?: string;
  /** Number of items per page */
  limit?: number;
  /**
   * Cap on pages fetched per run (default 10). Raise it for sources whose
   * full archive exceeds `limit × 10` — Legistar's event history is ~500 rows
   * and growing (#1162). Hitting the cap is reported as a warning on the
   * result, never a silent truncation.
   */
  maxPages?: number;
}

/**
 * Full declarative region configuration.
 * Replaces procedural scraper code with a config object.
 */
export interface DeclarativeRegionConfig {
  /** Region identifier (e.g., "california") */
  regionId: string;
  /** Human-readable region name (e.g., "California") */
  regionName: string;
  /** Region description */
  description: string;
  /** IANA timezone */
  timezone: string;
  /** Two-letter US state code (e.g., "CA"). Used to scope federal data to this region. */
  stateCode?: string;
  /** regionId of this region's parent (e.g., "california" for a CA county). Omit for top-level regions. */
  parentRegionId?: string;
  /** Census FIPS code: 2-digit for states, 5-digit for counties, 7-digit for places. Join key to PostGIS jurisdictions table. */
  fipsCode?: string;
  /** Data sources to scrape */
  dataSources: DataSourceConfig[];
  /** Rate limiting defaults */
  rateLimit?: {
    requestsPerSecond: number;
    burstSize: number;
  };
  /** Cache TTL in milliseconds */
  cacheTtlMs?: number;
  /** Request timeout in milliseconds */
  requestTimeoutMs?: number;
  /**
   * Strip leading zeros from representative externalId trailing segment
   * (e.g. ca-assembly-01 → ca-assembly-1). Opt-in; default false.
   * Set true for regions whose LLM manifests emit zero-padded district numbers.
   */
  normalizeExternalIdDistrict?: boolean;
  /**
   * Regex pattern strings (case-insensitive) matched against scraped
   * representative bio text. Bios matching any pattern are discarded as
   * nav junk. Defaults to no filtering if omitted.
   */
  bioNoisePatterns?: string[];
  /**
   * Regex pattern strings (case-insensitive) REMOVED from a scraped
   * representative bio wherever they match — unlike `bioNoisePatterns`,
   * which discards the whole bio.
   *
   * For trailing call-to-action chrome a container selector cannot
   * exclude: the California Senate caucus template ends a bio with
   * "Read Bio" or "Learn More About Jesse". Anchor them with `$`.
   * Measured on the first 20 scraped Senate bios: 8 carried one.
   */
  bioTrimPatterns?: string[];
  /**
   * Civic-boundary geometry sources (TIGER + ArcGIS FeatureServer). Read
   * by the consumer's BoundaryLoaderService to populate the jurisdictions
   * table. Mirrors the @opuspopuli/regions schema field of the same name —
   * kept in sync manually (the @opuspopuli/common types are duplicated from
   * the schema to avoid a hard dependency on the regions package). See
   * opuspopuli#804.
   */
  boundarySources?: BoundarySourcesConfig;
}

/**
 * Civic-boundary geometry sources for one region. The consumer's
 * BoundaryLoaderService reads this block, dispatches to TIGER and
 * ArcGIS FeatureServer fetchers, and upserts on fipsCode/ocdId. Mirrors
 * the BoundarySourcesConfig definition in
 * @opuspopuli/regions/schema/region-plugin.schema.json. See opuspopuli#804.
 */
export interface BoundarySourcesConfig {
  /**
   * Open Civic Data ID prefix for this region,
   * e.g. 'ocd-division/country:us/state:ca'. All jurisdiction OCD-IDs are
   * composed as `${ocdIdPrefix}${ocdIdSegment}`.
   */
  ocdIdPrefix: string;
  /**
   * US Census TIGER/Line layers. Each maps one ArcGIS MapServer layer to a
   * JurisdictionType. Omit entirely when the region has no TIGER coverage.
   */
  tigerLayers?: TigerLayerConfig[];
  /**
   * Arbitrary ArcGIS FeatureServer endpoints for jurisdictions TIGER
   * doesn't cover (fire districts, water districts, etc.).
   */
  geoportalLayers?: GeoportalLayerConfig[];
  /**
   * EPSG code of the projected coordinate system this region's maps are
   * drawn in, e.g. 3310 (California Albers). Without it no map shapes are
   * built; boundaries still load (#1475).
   */
  displayProjection?: number;
}

/**
 * Supported `${...}` placeholders inside `where`, `ocdIdSegment`, and
 * `nameTemplate` fields below: `${fipsCode}` (region's fipsCode),
 * `${stateCode}` (two-letter), `${name}` (the layer's nameField value
 * for a given feature), `${district}` (the districtField value).
 *
 * Inside `ocdIdSegment`, `${name}` is normalized — whitespace to
 * underscores, lowercased — for OCD-ID format compatibility. Inside
 * `nameTemplate`, `${name}` is substituted verbatim.
 */
export interface TigerLayerConfig {
  /**
   * TIGER MapServer path. With `layerName` set, this is the SERVICE root
   * ('Legislative/MapServer') and the layer index is resolved at fetch time.
   * Without it, a literal service+index path ('State_County/MapServer/1') —
   * supported for back-compat, but index addressing is how production
   * ingested the wrong Congress: TIGERweb prepends new vintage groups, so
   * index 0 silently changed from the 119th to the 120th Congressional
   * Districts when Census published the mid-decade map.
   */
  layer: string;
  /**
   * Exact TIGERweb layer NAME to resolve against the service directory,
   * e.g. '119th Congressional Districts', '2024 State Legislative
   * Districts - Upper', 'Counties'. The name carries the legal identity
   * (which Congress / legislature / entity); the index only carries a
   * position that Census reshuffles every vintage roll. Duplicate names
   * across vintage groups resolve to the LOWEST index — TIGERweb lists the
   * newest geometry benchmark first, and any duplicate is the same legal
   * entity. No exact match → the layer is skipped with an error naming the
   * available layers, never silently substituted.
   */
  layerName?: string;
  /** ESRI WHERE clause. Defaults to `STATE='${fipsCode}'` when omitted. */
  where?: string;
  /** Comma-separated TIGER attribute fields to return, e.g. 'GEOID,NAME'. */
  outFields: string;
  jurisdictionType: BoundaryJurisdictionType;
  level: BoundaryJurisdictionLevel;
  /**
   * TIGER attribute key whose value supplies `${name}` substitutions.
   * Typically 'NAME' or a district code like 'SLDUST'/'SLDLST'.
   */
  nameField: string;
  /**
   * TIGER attribute key holding the canonical fips_code for upsert.
   * Defaults to 'GEOID'.
   */
  fipsField?: string;
  /**
   * Prefix prepended to fipsField value before persisting. Disambiguates
   * GEOID collisions across layers (e.g. 'sldu-' / 'sldl-').
   */
  fipsPrefix?: string;
  /** TIGER attribute key supplying `${district}` substitutions. */
  districtField?: string;
  /** Segment appended to ocdIdPrefix to form the full OCD-ID. */
  ocdIdSegment?: string;
  /** Template for the persisted jurisdiction name. Defaults to `${name}`. */
  nameTemplate?: string;
  /**
   * Display-only geometry for the same features, typically the Census
   * cartographic (shoreline-clipped) version. Drawn on maps, never used to
   * place an address in a district. Matched to this layer's rows by its
   * fipsField and fipsPrefix, and fetched with its `where` (#1475).
   */
  display?: DisplayLayerConfig;
  /**
   * Which map of these features this layer is, where a redistricting keeps
   * the same features under a new map, e.g. 'ab-604' (#1494). Rows of two
   * maps share OCD ids and differ by vintage. '' (omitted) for one map.
   */
  vintage?: string;
  /** The first day this layer's boundaries are in effect, 'YYYY-MM-DD'. */
  validFrom?: string;
  /** The day they stop being in effect (exclusive), 'YYYY-MM-DD'. */
  validUntil?: string;
}

/** Where a layer's display geometry comes from (#1475). */
export interface DisplayLayerConfig {
  /** ArcGIS MapServer SERVICE root. HTTPS only. */
  url: string;
  /** Exact layer name within that service, resolved like `layerName`. */
  layerName: string;
}

/**
 * Arbitrary ArcGIS FeatureServer layer descriptor — same placeholder
 * rules as TigerLayerConfig.
 */
export interface GeoportalLayerConfig {
  /** Full FeatureServer URL ending in /FeatureServer/<n>. HTTPS only. */
  url: string;
  /** ESRI WHERE clause. Defaults to '1=1'. */
  where?: string;
  /** Comma-separated FeatureServer attribute fields. */
  outFields: string;
  jurisdictionType: BoundaryJurisdictionType;
  level: BoundaryJurisdictionLevel;
  /** FeatureServer attribute key supplying `${name}`. */
  nameField: string;
  /**
   * FeatureServer attribute key used as fips_code. No default — geoportal
   * attribute names vary widely. Omit when no FIPS analog exists.
   */
  fipsField?: string;
  fipsPrefix?: string;
  /**
   * FeatureServer attribute key supplying `${district}` substitutions.
   * Added for county supervisorial layers (#1136) — the "geoportal layers
   * have no district numbers" assumption held for fire/water districts but
   * not for county-published political districts (e.g. Sonoma's SupNum).
   */
  districtField?: string;
  ocdIdSegment?: string;
  nameTemplate?: string;
  /**
   * Which map of these features this layer is, where a redistricting keeps
   * the same features under a new map, e.g. 'ab-604' (#1494). Rows of two
   * maps share OCD ids and differ by vintage. '' (omitted) for one map.
   */
  vintage?: string;
  /** The first day this layer's boundaries are in effect, 'YYYY-MM-DD'. */
  validFrom?: string;
  /** The day they stop being in effect (exclusive), 'YYYY-MM-DD'. */
  validUntil?: string;
  /**
   * Draw this layer on the region's maps from its own geometry, where the
   * source publishes no separate display version (#1494).
   */
  drawn?: boolean;
  /** The source's name as a map credits it, for a drawn layer. */
  sourceName?: string;
}

/** Single source of truth for boundary-layer jurisdiction types. */
export type BoundaryJurisdictionType =
  | "COUNTY"
  | "CITY"
  | "STATE_SENATE_DISTRICT"
  | "STATE_ASSEMBLY_DISTRICT"
  | "CONGRESSIONAL_DISTRICT"
  | "SCHOOL_DISTRICT_UNIFIED"
  | "SCHOOL_DISTRICT_ELEMENTARY"
  | "SCHOOL_DISTRICT_HIGH"
  | "COMMUNITY_COLLEGE_DISTRICT"
  | "WATER_DISTRICT"
  | "FIRE_DISTRICT"
  | "TRANSIT_DISTRICT"
  | "SPECIAL_DISTRICT"
  | "COUNTY_SUPERVISOR_DISTRICT";

/** Single source of truth for boundary-layer hierarchy levels. */
export type BoundaryJurisdictionLevel =
  | "FEDERAL"
  | "STATE"
  | "COUNTY"
  | "MUNICIPAL"
  | "DISTRICT";

// ============================================
// PIPELINE RESULTS
// ============================================

/**
 * Result of a structural analysis operation.
 */
export interface StructuralAnalysisResult {
  /** The derived manifest */
  manifest: StructuralManifest;
  /** Whether this was loaded from cache (no LLM call) */
  fromCache: boolean;
  /** Whether the structure changed since last analysis */
  structureChanged: boolean;
  /** Analysis duration in milliseconds (0 if cached) */
  analysisTimeMs: number;
}

/**
 * Result of content extraction using a manifest.
 */
export interface ExtractionResult<T> {
  /** Extracted items (empty when using batch mode) */
  items: T[];
  /** The manifest version used */
  manifestVersion: number;
  /**
   * The `PipelineExecution` that produced these items, when one was recorded
   * (#1280). Absent when execution tracking is unavailable — a null is honest,
   * and downstream must persist it as null rather than guessing.
   */
  executionId?: string;
  /** The `StructuralManifest` the extraction ran under, when one exists. */
  manifestId?: string;
  /**
   * Attestation for a prompt this extraction sent directly, outside its
   * manifest: the `pdf` path's text rules (#1414), or the detail crawler's
   * extraction plan for a source with no declared `detailFields` (#1644).
   * The structural-analysis prompt's hash lives on the manifest instead.
   * Absent when no such prompt was sent.
   */
  promptHash?: string;
  promptVersion?: string;
  /** Whether extraction succeeded fully */
  success: boolean;
  /** Per-item extraction warnings (non-fatal) */
  warnings: string[];
  /** Fatal errors that prevented extraction */
  errors: string[];
  /** Extraction duration in milliseconds */
  extractionTimeMs: number;
  /** Total item count (useful in batch mode where items array is empty) */
  itemCount?: number;
  /**
   * True when manifest analysis was deferred to the async worker queue.
   * Items will be empty or extracted with a stale manifest this run;
   * the next run will find the freshly-derived manifest in cache.
   */
  pendingManifestAnalysis?: boolean;
  /** Structured selector/schema failure diagnostics (#966 W1) */
  selectorFailures?: SelectorFailure[];
}

/**
 * Structured diagnostic for a selector or schema failure during extraction.
 *
 * This is the "which selector failed" record (#966 W1): unlike the flat
 * `warnings`/`errors` strings, it survives with enough structure for the
 * self-heal evaluation — and later the selector-repair agent — to act on
 * without re-parsing English.
 */
export interface SelectorFailure {
  /** Failure class */
  kind:
    | "container_miss"
    | "item_miss"
    | "field_miss"
    | "date_parse_miss"
    | "detail_field_error"
    /** A declared detail field empty on ≥50% of fetched detail pages (#1642) */
    | "detail_field_miss"
    /** EVERY declared detail field empty on ≥50% of pages: the site changed (#1642) */
    | "detail_plan_miss"
    | "schema_reject";
  /** The selector that failed to match, when one is implicated */
  selector?: string;
  /** Enclosing scope selector (item/field misses) */
  containerSelector?: string;
  /** Field name, for field-level and schema failures */
  field?: string;
  /** Whether the field was marked required (field_miss only) */
  required?: boolean;
  /**
   * Fraction affected: of extracted items (field_miss / schema_reject), of
   * fetched detail pages (detail_field_miss / detail_plan_miss), or of the
   * values date_parse was given (date_parse_miss)
   */
  missRatio?: number;
  /** Deduplicated Zod issue summaries (schema_reject only) */
  schemaIssues?: string[];
  /** Human-readable summary */
  message: string;
}

/**
 * Raw extraction result before domain mapping.
 */
export interface RawExtractionResult {
  /** Raw extracted records */
  items: Record<string, unknown>[];
  /** Whether extraction succeeded */
  success: boolean;
  /** Non-fatal warnings */
  warnings: string[];
  /** Fatal errors */
  errors: string[];
  /** Structured selector-level failure diagnostics (#966 W1) */
  selectorFailures?: SelectorFailure[];
  /**
   * Attestation for the detail crawler's extraction-plan prompt (#1644), set
   * when a plan was derived by a model rather than declared. Carried onto
   * `ExtractionResult` alongside domain mapping.
   */
  promptHash?: string;
  promptVersion?: string;
}

/**
 * Pipeline execution telemetry.
 */
export interface PipelineMetrics {
  sourceUrl: string;
  dataType: DataType;
  structureAnalysisMs?: number;
  manifestCacheHit: boolean;
  structureChanged: boolean;
  extractionMs: number;
  itemsExtracted: number;
  itemsFailed: number;
  selfHealTriggered: boolean;
  llmProvider?: string;
  llmModel?: string;
  llmTokensUsed?: number;
  timestamp: Date;
}
