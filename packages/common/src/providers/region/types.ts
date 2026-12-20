/**
 * Region Provider Types and Interfaces
 *
 * Strategy Pattern for region-specific data providers.
 * Supports swapping between different region implementations (e.g., California, Texas).
 * Forks implement their own provider to fetch data from their region's sources.
 */

import type {
  BatchCallback,
  DataSourceConfig,
  SourceUnavailableReason,
} from "../scraping-pipeline/types.js";
import type { PubinfoRow } from "./pubinfo-types.js";

/**
 * Supported data types for region content
 */
export enum DataType {
  PROPOSITIONS = "propositions",
  /// Both scheduled meetings (calendar/daily-file sources) AND past
  /// meeting minutes / journals (pdf_archive sources). The plugin
  /// partitions sources by sourceType inside fetchMeetings /
  /// fetchMeetingMinutes. The downstream LegislativeAction linker
  /// runs after Minutes upsert as part of the meetings sync.
  /// Issue #665.
  MEETINGS = "meetings",
  REPRESENTATIVES = "representatives",
  CAMPAIGN_FINANCE = "campaign_finance",
  LOBBYING = "lobbying",
  /// Region governmental structure, process, and vocabulary
  /// (chambers, measure types, lifecycle stages with status patterns,
  /// glossary). Scraped from canonical sources like a state
  /// legislature's "how a bill becomes law" page; the private
  /// prompt-service extracts a structured CivicsBlock + plain-language
  /// rewrites for laypeople. See OpusPopuli/opuspopuli#669 +
  /// OpusPopuli/opuspopuli-regions#15.
  CIVICS = "civics",
  /// Individual legislative bills (AB, SB, ACA, SCA, etc.) scraped
  /// from official legislature websites (leginfo.legislature.ca.gov
  /// for California). Includes bill metadata, author/co-author
  /// assignments, committee referrals, and per-member roll-call votes.
  /// See OpusPopuli/opuspopuli#686.
  BILLS = "bills",
  /// Per-county signature thresholds for a county initiative, from the
  /// state's own election records — the Statement of Vote supplies the
  /// Elections Code §9118 denominator (all gubernatorial candidates at the
  /// last gubernatorial general, NOT the winner), the Report of Registration
  /// supplies registered voters.
  ///
  /// Sourced through the region config rather than a script so a second
  /// state is a JSON edit, and so the figures refresh on the sync cron:
  /// gubernatorial votes change every four years, but registration is
  /// republished several times a year. See OpusPopuli/opuspopuli#1107.
  COUNTY_THRESHOLDS = "county_thresholds",
  /// The elections a region's voters face, with the deadlines its election
  /// calendar states, into `election_dates` (#1496). An html_scrape source
  /// whose linkDiscovery reaches each election's key-dates page and whose
  /// staticManifest reads it; no deadline is ever computed.
  ELECTION_DATES = "election_dates",
  /// County figures, one row per (county, metric, vintage), into
  /// `county_statistics` (#1485). A source's `statistics` block maps its
  /// columns to metrics; the file layout is `bulk.csv` or `bulk.xlsx`, read
  /// and reconciled against the state's own row as `county_thresholds` is.
  COUNTY_STATISTICS = "county_statistics",
  /// Civic-boundary geometries (counties, cities, congressional / state
  /// legislative districts, county supervisorial districts, school &
  /// special districts) loaded into `jurisdictions` from the active
  /// region's `boundarySources`. Runs on the region-sync queue so the
  /// ~5-minute load survives a client disconnect / proxy timeout rather
  /// than aborting the load partway through. See OpusPopuli/opuspopuli#1122.
  BOUNDARIES = "boundaries",
}

/**
 * Proposition status values
 */
export enum PropositionStatus {
  PENDING = "pending",
  PASSED = "passed",
  FAILED = "failed",
  WITHDRAWN = "withdrawn",
}

/**
 * Region information and configuration
 */
export interface RegionInfo {
  id: string;
  name: string;
  description: string;
  timezone: string;
  dataSourceUrls?: string[];
  /**
   * Two-letter US state code (e.g., "CA"). Optional — federal-only plugins
   * leave this unset. The boundary loader uses it as the `${stateCode}`
   * placeholder when fetching from TIGER + ArcGIS sources. See opuspopuli#804.
   */
  stateCode?: string;
  /**
   * Census FIPS code — 2-digit for states, 5-digit for counties, 7-digit
   * for places. Used as the `${fipsCode}` placeholder in TIGER WHERE clauses
   * and as a join key against the consumer's jurisdictions table. See opuspopuli#804.
   */
  fipsCode?: string;
}

/**
 * A physical office location (Capitol or district)
 */
export interface Office {
  name: string;
  address?: string;
  phone?: string;
  fax?: string;
}

/**
 * Contact information for representatives
 */
export interface ContactInfo {
  email?: string;
  website?: string;
  offices?: Office[];
}

/**
 * AI-segmented section of a proposition's fullText — a ToC anchor with
 * character-offset bounds into the source. Empty when analysis hasn't run.
 */
export interface PropositionAnalysisSection {
  heading: string;
  /** Inclusive char offset into Proposition.fullText where this section starts. */
  startOffset: number;
  /** Exclusive char offset where the section ends. */
  endOffset: number;
}

/**
 * A single AI-derived claim about the proposition with a citation back
 * into the source text. Used by ClaimAttribution footnotes to scroll
 * the reader from the analysis to the supporting passage.
 */
export interface PropositionAnalysisClaim {
  /** The plain-language claim itself (appears as a footnote target). */
  claim: string;
  /** Which analysis field the claim backs: 'keyProvisions' | 'fiscalImpact' | 'yesOutcome' | 'noOutcome' | 'existingCurrent' | 'existingProposed' | 'summary'. */
  field: string;
  /** Inclusive char offset into fullText where the supporting passage starts. */
  sourceStart: number;
  /** Exclusive char offset where the supporting passage ends. */
  sourceEnd: number;
  /**
   * The passage the model quoted verbatim, under the quote-then-locate
   * contract (#1212). Offsets above are DERIVED from this by locating it in
   * `fullText` — the model no longer asserts them, because asking it for
   * character positions produced a measured 2% accuracy.
   *
   * Absent on rows generated under the older offsets contract.
   */
  sourceQuote?: string;
  /**
   * Whether the citation was verified by locating `sourceQuote` in the source.
   *
   * Only ever true for a quote that code found. A claim that cannot be
   * verified must not be rendered as a citation — fail closed, matching the
   * petition-verification precedent where an unmatched scan degrades to
   * unverified rather than guessing.
   */
  verified?: boolean;
  confidence?: "high" | "medium" | "low";
}

/**
 * Current-law vs. proposed-change comparison for a ballot measure.
 */
export interface PropositionExistingVsProposed {
  current: string;
  proposed: string;
}

/**
 * Proposition/ballot measure data
 */
/**
 * Which pipeline run produced a civic row (#1280).
 *
 * Stamped onto items as they leave the pipeline, so that when a scrape goes
 * wrong — a selector breaks, a manifest changes shape, an extraction silently
 * yields nothing — the affected rows can be listed and a re-run scoped to
 * them. Without it the blast radius of a bad run is "unknown", which in
 * practice means "everything" (#1219, #1220).
 *
 * Every field is optional and may legitimately be absent: a run with no
 * execution tracking bound records nothing, and a null is honest where a
 * fabricated reference would be indistinguishable from a real one.
 */
export interface RowProvenance {
  /** The `PipelineExecution` that produced this row. */
  pipelineExecutionId?: string;
  /** The `StructuralManifest` the extraction ran under, where one exists. */
  manifestId?: string;
  /** The manifest version used. */
  manifestVersion?: number;
  /**
   * The archived fetch this row's source text was extracted from (#1306).
   *
   * Unlike the fields above this is stamped **per item**, at the detail fetch
   * that produced the text — a run-level value would point most rows at some
   * other page's bytes.
   */
  sourceVersionId?: string;
}

/**
 * One election as its calendar states it (#1496), from an `election_dates`
 * source. Days are calendar days, `YYYY-MM-DD`: an election day is a day in
 * the state's own time, not an instant.
 */
export interface ElectionDate extends RowProvenance {
  /** As the calendar names it, e.g. "General Election". */
  name: string;
  /** e.g. 'primary', 'general', 'special'. */
  kind: string;
  date: string;
  /** As the calendar states it. Never computed from `date`. */
  registrationDeadline: string;
  /** As the calendar states it; absent when it states none. */
  vbmRequestDeadline?: string;
  /** The page the dates were read from. */
  sourceUrl?: string;
}

export interface Proposition extends RowProvenance {
  externalId: string;
  title: string;
  summary: string;
  fullText?: string;
  status: PropositionStatus;
  electionDate?: Date;
  sourceUrl?: string;

  /** AI-generated plain-language one-liner. */
  analysisSummary?: string;
  /** "This would..." bullets. */
  keyProvisions?: string[];
  fiscalImpact?: string;
  /** What a yes vote concretely means. */
  yesOutcome?: string;
  /** What a no vote concretely means. */
  noOutcome?: string;
  existingVsProposed?: PropositionExistingVsProposed;
  analysisSections?: PropositionAnalysisSection[];
  analysisClaims?: PropositionAnalysisClaim[];
  /** 'ai-generated' | 'manual' — reserved for future editorial override. */
  analysisSource?: "ai-generated" | "manual";
  /** Prompt hash from PromptServiceResponse — used to detect stale analyses. */
  analysisPromptHash?: string;
  analysisGeneratedAt?: Date;
}

/**
 * Legislative meeting data
 */
export interface Meeting extends RowProvenance {
  externalId: string;
  title: string;
  body: string;
  scheduledAt: Date;
  location?: string;
  agendaUrl?: string;
  videoUrl?: string;
  minutes?: string;
  /** The source's key URL — the list page the row came from. */
  sourceUrl?: string;
  /**
   * How to give public comment, in the agenda's own words (#1495). Absent
   * when the agenda wasn't read this run; null when it was read and the
   * passage wasn't in it, so instructions that were there aren't kept.
   */
  publicComment?: AgendaPassage | null;
}

/** A passage read from a meeting's agenda, with where and when (#1495). */
export interface AgendaPassage {
  text: string;
  retrievedAt: Date;
  /** The archived agenda PDF it came from, when the archive is bound. */
  sourceVersionId?: string;
}

/**
 * A legislative committee assignment for a representative
 */
export interface CommitteeAssignment {
  name: string;
  /**
   * "Chair", "Vice Chair", "Co-Chair", "Member" — or absent.
   *
   * Explicitly nullable, not merely optional: these arrive in a JSONB column
   * populated by extraction, and a `{"role": null}` entry is a shape the
   * database genuinely holds. Typed `role?: string`, the specs covering the
   * null branch of `normaliseRole` had to cast, which meant they asserted
   * behaviour the type system said could not happen.
   */
  role?: string | null;
  url?: string;
}

/**
 * Provenance of a representative's bio text.
 * - 'scraped': extracted from an official source (e.g., Senate website)
 * - 'ai-generated': produced by the LLM from structured public record data
 */
export type BioSource = "scraped" | "ai-generated";

/**
 * Per-sentence attribution for an AI-generated biography. Populated
 * when the LLM returns its claim breakdown alongside the bio text.
 * See #602.
 */
export interface BioClaim {
  /** Verbatim sentence from the bio this claim describes. */
  sentence: string;
  /** Where the fact came from. */
  origin: "source" | "training";
  /**
   * For origin="source": dot-path in the source data (e.g., "committees[0].name"). null otherwise.
   */
  sourceField?: string | null;
  /**
   * For origin="training": short phrase describing the kind of source
   * the fact is drawn from (e.g., "official legislative bio",
   * "press coverage of 2022 election"). null for source-origin claims.
   * Advisory hint, not a verified citation.
   */
  sourceHint?: string | null;
  /** LLM's self-reported confidence. */
  confidence?: "high" | "medium";
}

/**
 * Elected representative data
 */
export interface Representative {
  externalId: string;
  /** regionId of the plugin that produced this rep (e.g. "california", "california-sonoma"). */
  regionId?: string;
  name: string;
  chamber: string;
  district: string;
  party: string;
  photoUrl?: string;
  contactInfo?: ContactInfo;
  committees?: CommitteeAssignment[];
  committeesSummary?: string;
  bio?: string;
  bioSource?: BioSource;
  bioClaims?: BioClaim[];
  /**
   * The archived detail page this rep was extracted from (representatives
   * Phase B §2) — {@link RowProvenance.sourceVersionId}, stamped per item at
   * the fetch. Absent when no detail page was fetched for this rep.
   */
  sourceVersionId?: string;
}

// ============================================
// MEETING MINUTES + LEGISLATIVE ACTIONS (issue #665)
// ============================================

/**
 * A meeting-minutes / journal document. The canonical PDF that records
 * what happened in a chamber session or committee hearing — daily
 * journals, committee hearing minutes, etc.
 *
 * V1 stores the document as opaque text + audit metadata at ingest
 * time; downstream passes (the legislative-action linker for V1, AI
 * summarization for V2) mine `rawText` to produce structured records.
 *
 * `committeeId` is set when the document is single-committee minutes;
 * null for chamber-wide daily journals. `meetingId` is set when the
 * document corresponds to a calendared meeting (most chamber-wide
 * daily journals leave it null).
 *
 * Revision handling: when the clerk re-publishes the same session
 * day's PDF (e.g. `adj042826_r1.pdf`), it lands as a new row with
 * `revisionSeq=1` and `isActive=true`; the original's `isActive` is
 * flipped to false.
 */
export interface Minutes extends RowProvenance {
  externalId: string;
  /** "Assembly" | "Senate" — V1 is CA Assembly only. */
  body: string;
  date: Date;
  /** 0 for the original publication, 1+ for revisions in publication order. */
  revisionSeq: number;
  /** True for the canonical-current version. */
  isActive: boolean;
  /** Set when the document is single-committee minutes. Null for chamber-wide daily journals. */
  committeeId?: string;
  /** Set when the document corresponds to a calendared meeting. */
  meetingId?: string;
  pageCount?: number;
  sourceUrl: string;
  /** Full pdf-parse output. Capped ~256kB at write time. */
  rawText?: string;
  /** V2 — AI-generated plain-language synopsis of the session/committee day. */
  summary?: string;
  /** V2 — structured decisions + flagged concerns extracted from rawText,
   *  each with a citation for verification (#813). */
  summaryClaims?: MinutesSummaryClaim[];
  parsedAt?: Date;
}

/**
 * Kind of claim surfaced from a minutes/journal AI synopsis — drives the
 * frontend badge and filtering (#813).
 */
export type MinutesSummaryClaimKind =
  | "decision"
  | "concern"
  | "controversy"
  | "public_comment"
  | "disclosure";

/**
 * Citation anchoring a {@link MinutesSummaryClaim} back into the minutes
 * rawText, so a citizen-facing view can show the supporting passage.
 */
export interface MinutesSummaryCitation {
  /** Optional page/section hint from the PDF, e.g. "p. 12". */
  pageHint?: string;
  /** Verbatim supporting quote from rawText. */
  quote?: string;
}

/**
 * A single structured claim extracted from a minutes document by the
 * MinutesSummaryService — a decision the committee made or a concern worth
 * flagging — with a citation back into rawText for verification (#813).
 */
export interface MinutesSummaryClaim {
  /** What kind of claim this is. */
  kind: MinutesSummaryClaimKind;
  /** Short headline, e.g. "Voted 5-2 to advance AB 1234". */
  title: string;
  /** 1–2 sentence plain-language context. */
  detail: string;
  /** Citation back into the source for trust/verification. */
  citation: MinutesSummaryCitation;
  /** External IDs of bills referenced by this claim (links to bill data). */
  billRefs?: string[];
  /** Severity, meaningful for `concern` / `controversy` kinds. */
  severity?: "low" | "medium" | "high";
}

/**
 * Structured output of the minutes AI synopsis pass — written to
 * `Minutes.summary` + `Minutes.summaryClaims` (#813).
 */
export interface MinutesSummaryResult {
  /** 2–4 sentence plain-English overview of the session/committee day. */
  summary: string;
  /** Decisions + flagged concerns extracted from the minutes. */
  claims: MinutesSummaryClaim[];
}

/**
 * Action types extracted from a Minutes document.
 */
export type LegislativeActionType =
  /** Roll-call presence on the morning rollcall. */
  | "presence"
  /**
   * A scheduled or recorded committee hearing referenced in the
   * minutes (e.g. "Committee on Public Safety / Date of Hearing:
   * April 21, 2026"). Has `committeeId` set; may have `propositionId`
   * for hearings on a specific measure.
   */
  | "committee_hearing"
  /**
   * Committee reporting back on a bill out of hearing — typically a
   * "do pass" / "do pass as amended" / "hold" verdict. Distinct from
   * `committee_hearing` (the scheduled meeting) — a hearing produces
   * zero or more reports.
   */
  | "committee_report"
  | "amendment"
  | "engrossment"
  | "enrollment"
  | "resolution"
  /** V2 — per-rep-per-bill vote tables */
  | "vote"
  /** V2 — floor speech text + summarization */
  | "speech";

export type LegislativeVotePosition = "yes" | "no" | "abstain" | "absent";

/**
 * One discrete legislative action extracted from a Minutes document.
 *
 * `passageStart` / `passageEnd` are character offsets into the parent
 * Minutes' `rawText`. Citizens building a "letter to my rep" with a
 * quoted action use these offsets to pull the verbatim passage out of
 * the source. `text` is the already-extracted excerpt (denormalized for
 * query performance); offsets let the UI re-anchor the quote in
 * context.
 *
 * `body` and `date` are denormalized from the parent Minutes so the
 * canonical "rep activity feed" / "bill history" / "committee history"
 * queries don't require a JOIN to filter by date.
 */
export interface LegislativeAction {
  externalId: string;
  /**
   * Parent Minutes database id. Set after the Minutes row is inserted —
   * undefined in fetcher output. The fetcher returns actions nested
   * inside `MinutesWithActions` so the parent→child relationship is
   * preserved without this field.
   */
  minutesId?: string;
  /** "Assembly" | "Senate" — denormalized from minutes. */
  body: string;
  /** Denormalized from minutes. */
  date: Date;
  actionType: LegislativeActionType;
  /** Set by the linker. Null when the linker can't resolve to a known rep. */
  representativeId?: string;
  /** Set by the linker. Null when the bill isn't yet a qualified proposition. */
  propositionId?: string;
  /** Set by the linker. Null for non-committee actions. */
  committeeId?: string;
  /** Vote-only. Null for non-vote actions in V1. */
  position?: LegislativeVotePosition;
  /** Verbatim source excerpt. Truncate at 4kB at write time. */
  text?: string;
  /** V2 — AI-generated summary for long-form actions. */
  summary?: string;
  /** Inclusive char offset into the parent Minutes' rawText where the
   *  action's source passage begins. */
  passageStart?: number;
  /** Exclusive char offset into the parent Minutes' rawText where the
   *  action's source passage ends. */
  passageEnd?: number;
  /** Page within the parent minutes document. */
  sourcePage?: number;
  /** Pre-link reference text. Surname / "Assembly Bill No. N" / committee name. */
  rawSubject?: string;
}

/**
 * Fetcher output shape — a Minutes record bundled with any actions
 * already extracted at fetch time. V1 fetchers return Minutes only
 * (empty `actions`); the backend linker fills in actions in a
 * downstream pass after the Minutes row has a database id.
 *
 * Used as the `IRegionProvider.fetchLegislativeActions()` return type
 * so the parent→children relationship is explicit through the pipeline
 * boundary (before any DB ids exist).
 */
/**
 * Carries RowProvenance on the wrapper, not only on the inner `minutes`:
 * items are stamped uniformly at the top level as they leave the pipeline
 * (#1280), and the persist path reads it from wherever it lands.
 */
export interface MinutesWithActions extends RowProvenance {
  minutes: Minutes;
  actions: LegislativeAction[];
}

// ============================================
// BILLS (issue #686)
// ============================================

/**
 * Individual member vote position on a bill roll call.
 * Superset of LegislativeVotePosition — bill votes distinguish
 * excused absences and no-votes from true absences.
 */
export type BillVotePosition =
  | "yes"
  | "no"
  | "abstain"
  | "absent"
  | "excused"
  | "no_vote";

/**
 * One member's vote on a specific bill roll call. `representativeExternalId`
 * is resolved by name-matching at sync time and may be undefined when the
 * linker cannot find a matching representative record.
 */
export interface BillVote {
  billExternalId: string;
  /** Raw member name from the roll-call table — preserved for linker re-runs. */
  representativeName: string;
  /** Resolved by BillAuthorLinker against Representative.externalId. */
  representativeExternalId?: string;
  /** "Assembly" | "Senate" */
  chamber: string;
  voteDate: Date;
  position: BillVotePosition;
  /** The motion being voted on, e.g. "Do Pass" | "Do Pass as Amended". */
  motionText?: string;
  sourceUrl: string;
}

/**
 * A legislative bill scraped from an official legislature website.
 *
 * `authorExternalId` and `coAuthorExternalIds` are resolved by the
 * BillAuthorLinker after upsert — they may be undefined when no matching
 * representative record exists (e.g. the author has left office).
 * `committeeNames` are the raw strings from the bill page used to link
 * against LegislativeCommittee records at sync time.
 */
export interface Bill extends RowProvenance {
  /** Stable key: sessionYear + measureTypeCode + number, e.g. "20232024AB1234". */
  externalId: string;
  /** Human-readable bill number, e.g. "AB 1234". */
  billNumber: string;
  /** Legislative session, e.g. "2023-2024". */
  sessionYear: string;
  /** Maps to MeasureType.code from civics data: AB, SB, ACA, SCA, etc. */
  measureTypeCode: string;
  title: string;
  subject?: string;
  /** Lifecycle status string as it appears on the official source page. */
  status?: string;
  /** Id of the matching LifecycleStage from civics data. Resolved at sync time. */
  currentStageId?: string;
  lastAction?: string;
  lastActionDate?: Date;
  fiscalImpact?: string;
  /** URL to the bill's full text on the official source site. */
  fullTextUrl?: string;
  /** Resolved by BillAuthorLinker against Representative.externalId. */
  authorExternalId?: string;
  /** Raw author name string from the source page — preserved for linker input. */
  authorName?: string;
  coAuthorExternalIds: string[];
  /** Raw co-author name strings from the source page. */
  coAuthorNames: string[];
  /** Raw committee name strings used for BillCommitteeAssignment linking. */
  committeeNames: string[];
  votes: BillVote[];
  sourceUrl: string;
}

// ============================================
// CAMPAIGN FINANCE
// ============================================

/**
 * Committee types for campaign finance tracking
 */
export enum CommitteeType {
  CANDIDATE = "candidate",
  BALLOT_MEASURE = "ballot_measure",
  PAC = "pac",
  SUPER_PAC = "super_pac",
  PARTY = "party",
  SMALL_CONTRIBUTOR = "small_contributor",
  OTHER = "other",
}

/**
 * Campaign committee (fundraising entity)
 */
export interface Committee {
  externalId: string;
  name: string;
  type: CommitteeType;
  candidateName?: string;
  candidateOffice?: string;
  propositionId?: string;
  party?: string;
  status: "active" | "terminated";
  sourceSystem: "cal_access" | "fec";
  sourceUrl?: string;
}

/**
 * Campaign contribution (money received by a committee)
 */
export interface Contribution {
  externalId: string;
  committeeId?: string; // resolved post-sync by the cover-page linker via filingId (#980) — RCPT_CD's CMTE_ID is the contributor
  filingId?: string; // CalAccess FILING_ID from RCPT_CD — join key to the campaign-disclosure cover page (#980)
  amendId?: number; // CalAccess AMEND_ID — numeric so max() picks the latest version, not '9' over '10' (#992)
  scheduleCode?: string; // RCPT_CD FORM_TYPE — the SCHEDULE: 'A' monetary (F460 line 1), 'C' nonmonetary, 'I' misc; reconciliation must filter to 'A' (#992)
  donorName: string;
  donorType: "individual" | "committee" | "party" | "self" | "other";
  donorEmployer?: string;
  donorOccupation?: string;
  donorCity?: string;
  donorState?: string;
  donorZip?: string;
  amount: number;
  date: Date;
  electionType?: string;
  contributionType?: string;
  sourceSystem: "cal_access" | "fec";
}

/**
 * Campaign expenditure (money spent by a committee)
 */
export interface Expenditure {
  externalId: string;
  committeeId?: string; // resolved post-sync by the cover-page linker via filingId (#980) — EXPN_CD's CMTE_ID is the payee
  filingId?: string; // CalAccess FILING_ID from EXPN_CD — join key to the campaign-disclosure cover page (#980)
  amendId?: number; // CalAccess AMEND_ID (#992)
  scheduleCode?: string; // EXPN_CD FORM_TYPE — the SCHEDULE: 'E' payments (F460 line 6); 'D' is a MEMO restating E, so summing both double-counts (#992)
  payeeName?: string; // blank on 3,811,692 EXPN_CD rows carrying $2.11B — admitted and disclosed, not dropped (#991)
  amount: number;
  date?: Date; // blank on 5,232,951 EXPN_CD rows carrying $9.75B (#991). ORDER BY date DESC is NULLS FIRST in Postgres — order `nulls: 'last'`
  purposeDescription?: string;
  expenditureCode?: string;
  candidateName?: string;
  propositionTitle?: string;
  supportOrOppose?: "support" | "oppose";
  sourceSystem: "cal_access" | "fec";
}

/**
 * Independent expenditure (outside spending for/against candidate or measure)
 */
export interface IndependentExpenditure {
  externalId: string;
  committeeId?: string; // resolved post-sync by IndependentExpenditureLinkerService via filingId (#955)
  filingId?: string; // CalAccess FILING_ID from S496_CD — join key to the Form 496 cover page (#955)
  amendId?: number; // CalAccess AMEND_ID — superseded like Contribution's (#992, regions#97)
  committeeName: string;
  candidateName?: string;
  propositionTitle?: string;
  supportOrOppose: "support" | "oppose";
  amount: number;
  date: Date;
  electionDate?: Date;
  description?: string;
  sourceSystem: "cal_access" | "fec";
}

/**
 * Raw CVR2_CAMPAIGN_DISCLOSURE_CD record from CalAccess. Each row represents
 * one ballot-measure declaration on an FPPC Form 410 filing — links a filing
 * (and therefore a committee) to a specific measure with a support/oppose
 * code. Persisted as-is so the proposition-finance-linker can resolve to
 * (committeeId, propositionId) at link time, decoupled from the bulk-download
 * cycle order.
 */
export interface CommitteeMeasureFiling {
  externalId: string; // FILING_ID + LINE_ITEM + TRAN_ID (regions#97)
  filingId: string; // FILING_ID — joinable to Contribution.externalId / Expenditure.externalId
  amendId?: number; // AMEND_ID — superseded like Contribution's (#992, regions#97)
  ballotName?: string; // BAL_NAME — fuzzy-matches Proposition.title
  ballotNumber?: string; // BAL_NUM — e.g. "ACA 13"
  ballotJurisdiction?: string; // BAL_JURIS
  supportOrOppose?: "support" | "oppose"; // mapped from SUP_OPP_CD
  sourceSystem: "cal_access" | "fec";
}

/**
 * Raw Form 496 cover page (CVR_CAMPAIGN_DISCLOSURE_CD filtered to FORM_TYPE=F496)
 * from CalAccess. S496_CD line items carry only FILING_ID — the filer committee
 * (FILER_ID) and the IE target (candidate/measure + support/oppose) live here.
 * Persisted so IndependentExpenditureLinkerService can resolve each S496 line to
 * its committee + target by FILING_ID, decoupled from the bulk-download cycle (#955).
 */
export interface CvrFiling {
  externalId: string; // FILING_ID (one cover page per filing)
  filingId: string; // FILING_ID — join key from S496_CD line items
  filerId: string; // FILER_ID — same id space as Committee.externalId
  candidateName?: string; // CAND_NAML — IE target candidate
  candidateOffice?: string; // OFFICE_CD
  propositionTitle?: string; // BAL_NAME — IE target measure
  supportOrOppose?: "support" | "oppose"; // mapped from SUP_OPP_CD
  sourceSystem: "cal_access" | "fec";
}

/**
 * One numbered line from a filing's own summary page (CalAccess `SMRY_CD`,
 * filtered to Form 460) — the totals the committee reported itself, as opposed
 * to the itemized detail in `Contribution` / `Expenditure` (#992).
 *
 * Two uses. Reconciliation: itemized detail exceeding the committee's own
 * reported total means something is counted twice — the check that found the
 * amendment double-count. And unitemized contributions: Schedule A itemizes
 * only $100 and above, so smaller donations exist nowhere else.
 *
 * `amendId` is part of the identity here rather than superseded — this is the
 * summary *of* an amendment, and reconciliation compares against the latest.
 */
export interface FilingSummary {
  externalId: string; // FILING_ID:AMEND_ID:FORM_TYPE:LINE_ITEM
  filingId: string; // FILING_ID — join key to the itemized detail
  amendId?: number; // AMEND_ID
  formType: string; // FORM_TYPE — F460 today
  lineItem: string; // LINE_ITEM — string: 47 distinct values on F460, not all numeric
  amountA?: number; // AMOUNT_A — this reporting period
  amountB?: number; // AMOUNT_B — calendar-year cumulative
  amountC?: number; // AMOUNT_C — election-cycle cumulative, where the form carries one
  sourceSystem: "cal_access" | "fec";
}

/**
 * Aggregated result from campaign finance data fetch
 */
export interface CampaignFinanceResult {
  committees: Committee[];
  contributions: Contribution[];
  expenditures: Expenditure[];
  independentExpenditures: IndependentExpenditure[];
  committeeMeasureFilings: CommitteeMeasureFiling[];
  cvrFilings: CvrFiling[];
  filingSummaries: FilingSummary[];
}

/**
 * Sync result metadata
 */
export enum SyncDepth {
  /** Sync the top-level region plugin only (default — backward-compatible). */
  STATE = "STATE",
  /** Sync all enabled sub-region plugins (counties, districts). */
  COUNTY = "COUNTY",
  /** Sync STATE + COUNTY in one pass. */
  ALL = "ALL",
}

export interface SyncResult {
  regionId: string;
  dataType: DataType;
  itemsProcessed: number;
  itemsCreated: number;
  itemsUpdated: number;
  itemsSkipped: number;
  errors: string[];
  syncedAt: Date;
  /**
   * Set when the type was not synced because every source of it is
   * declared unavailable (#1600): why, so a run that did nothing says so
   * rather than reporting an empty success.
   */
  skipped?: SourceUnavailableReason;
}

/** A data type with no readable source, only declared ones (#1600). */
export interface UnavailableDataType {
  dataType: DataType;
  reason: SourceUnavailableReason;
}

/**
 * Strategy interface for region providers
 */
export interface IRegionProvider {
  /**
   * Get the provider name (e.g., "example", "california")
   */
  getName(): string;

  /**
   * Get region information and configuration
   */
  getRegionInfo(): RegionInfo;

  /**
   * Get the list of data types this provider supports
   */
  getSupportedDataTypes(): DataType[];

  /**
   * Fetch propositions from the region's data sources
   */
  fetchPropositions(): Promise<Proposition[]>;

  /**
   * Fetch meetings from the region's data sources
   */
  fetchMeetings(): Promise<Meeting[]>;

  /**
   * Fetch representatives from the region's data sources
   */
  /**
   * @param limit - Optional cap on representatives fetched PER data source
   *   (#1387). Assembly and Senate are separate sources, so 5 means "up to 5
   *   per chamber" — both shapes get exercised on a smoke test. Unset sweeps
   *   the roster. Implementations may ignore it.
   */
  fetchRepresentatives(limit?: number): Promise<Representative[]>;

  /**
   * Fetch campaign finance data from the region's data sources.
   * Optional — only implemented by plugins with campaign_finance data sources.
   * When onBatch is provided, bulk sources stream batches to the callback
   * instead of accumulating all records in memory, with a context saying
   * whether unchanged rows may be skipped.
   */
  fetchCampaignFinance?(
    onBatch?: BatchCallback<Record<string, unknown>>,
  ): Promise<CampaignFinanceResult>;

  /**
   * Fetch meeting-minutes / journal documents from `pdf_archive`
   * sources within the `meetings` dataType. Optional — only
   * implemented by plugins with at least one `pdf_archive` source.
   *
   * V1 returns Minutes records with empty `actions`; the backend's
   * downstream linker mines `rawText` post-sync to produce
   * `LegislativeAction` rows. Returning the bundled shape leaves
   * room for fetcher-side extraction in V2 (e.g. AI structural
   * analysis at fetch time) without changing the interface.
   *
   * The pipeline's `pdf_archive` handler walks the listing page
   * descending by date and stops at a watermark
   * (`ingestion_watermarks`) or a configured `maxNew` cap to bound
   * cold-start work. Issue #665.
   */
  fetchMeetingMinutes?(): Promise<MinutesWithActions[]>;

  /**
   * The elections the region's voters face, with the deadlines its election
   * calendar states (#1496). Optional — only plugins with `election_dates`
   * sources.
   */
  fetchElectionDates?(pipelineJobId?: string): Promise<ElectionDate[]>;

  /**
   * Fetch legislative bills from the region's official legislature website.
   * Optional — only implemented by plugins with `bills` data sources.
   * Returns raw Bill records; author/co-author/committee linking runs
   * as a post-sync pass in the region service. Issue #686.
   */
  fetchBills?(): Promise<Bill[]>;

  /**
   * Stream a bulk bills export (`bills` sources with `sourceType:
   * "bulk_download"`, e.g. the California Legislature's pubinfo tables) to
   * `onBatch`, one table at a time. Optional — only regions with a bulk bills
   * source implement it (`bills-phase-b.md`, D9).
   */
  fetchBillsBulk?(
    onBatch: BatchCallback<PubinfoRow>,
    pipelineJobId?: string,
  ): Promise<void>;

  /**
   * Get the provider's configured data sources, optionally filtered by
   * `dataType`. Returns the raw `DataSourceConfig[]` so the caller can
   * read URLs, content goals, hints, etc.
   *
   * Optional — only declarative providers expose their config this way.
   * Used by sync handlers that drive a generic per-source extraction
   * loop rather than per-region scraper code (civics is the first such
   * loop; see issue #669).
   */
  getDataSources?(dataType?: DataType): DataSourceConfig[];

  /**
   * The data types this provider has sources for but can read none of:
   * every source of them is declared unavailable (#1600). Optional, like
   * `getDataSources`.
   */
  getUnavailableDataTypes?(): UnavailableDataType[];
}

/**
 * Exception thrown when region data fetch fails
 */
export class RegionError extends Error {
  constructor(
    public provider: string,
    public dataType: DataType | string,
    public originalError: Error,
  ) {
    super(
      `Region data fetch failed in ${provider} for ${dataType}: ${originalError.message}`,
    );
    this.name = "RegionError";
  }
}
