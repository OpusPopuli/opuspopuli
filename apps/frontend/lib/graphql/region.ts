import { gql } from "@apollo/client";

// ============================================
// Types
// ============================================

export type PropositionStatus = "PENDING" | "PASSED" | "FAILED" | "WITHDRAWN";
export type DataType =
  | "PROPOSITIONS"
  | "MEETINGS"
  | "REPRESENTATIVES"
  | "CAMPAIGN_FINANCE"
  | "CIVICS"
  | "BILLS";

// ── AI output receipts (#1450) ────────────────────────────────────────────────

/** How a piece of text was produced. Decided by the backend from the row. */
export type AiProvenanceKind =
  | "AI"
  | "DETERMINISTIC"
  | "MANUAL"
  | "SCRAPED"
  | "UNKNOWN";

/**
 * The receipt for one AI-written output. Every field but `kind` may be
 * absent: rows predating provenance recording exist, and the receipt shows
 * "not recorded" rather than hiding the gap. `promptHash` resolves to the
 * exact published prompt text (prompt-service `attestation/`).
 */
export interface AiProvenance {
  kind: AiProvenanceKind;
  promptHash?: string | null;
  promptVersion?: string | null;
  llmModel?: string | null;
  llmDigest?: string | null;
  generatedAt?: string | null;
  sourceUrl?: string | null;
  sourceRef?: string | null;
  sourceFetchedAt?: string | null;
  sourcePublishedAt?: string | null;
}

/** Selection set for an `AiProvenanceModel` field; spread into each query. */
export const AI_PROVENANCE_FIELDS = `
  kind
  promptHash
  promptVersion
  llmModel
  llmDigest
  generatedAt
  sourceUrl
  sourceRef
  sourceFetchedAt
  sourcePublishedAt
`;

// ── Civics types ──────────────────────────────────────────────────────────────

export interface CivicText {
  verbatim: string;
  plainLanguage: string;
  sourceUrl: string;
}

export interface CivicsChamber {
  name: string;
  abbreviation: string;
  size: number;
  termYears: number;
  leadershipRoles: string[];
  description: CivicText;
}

export interface CitizenAction {
  verb: string;
  label: CivicText;
  url?: string;
  urgency: "active" | "passive" | "none";
}

export interface CivicsLifecycleStage {
  id: string;
  name: CivicText;
  shortDescription: CivicText;
  longDescription?: CivicText;
  statusStringPatterns: string[];
  citizenAction?: CitizenAction;
}

export interface CivicsMeasureType {
  code: string;
  name: string;
  chamber: string;
  votingThreshold: string;
  reachesGovernor: boolean;
  purpose: CivicText;
  lifecycleStageIds: string[];
}

export interface CivicsGlossaryEntry {
  term: string;
  slug: string;
  definition: CivicText;
  longDefinition?: CivicText;
  relatedTerms: string[];
}

export interface CivicsSessionScheme {
  cadence: string;
  namingPattern: string;
  description: CivicText;
}

export interface CivicsBlock {
  chambers: CivicsChamber[];
  measureTypes: CivicsMeasureType[];
  lifecycleStages: CivicsLifecycleStage[];
  sessionScheme?: CivicsSessionScheme;
  glossary: CivicsGlossaryEntry[];
  /**
   * One receipt per official page the data was extracted from (#1450).
   * Each item's `sourceUrl` names its page.
   */
  sources?: AiProvenance[];
}

// ─────────────────────────────────────────────────────────────────────────────

export interface RegionInfo {
  id: string;
  name: string;
  description: string;
  timezone: string;
  dataSourceUrls?: string[];
  supportedDataTypes: DataType[];
  civics?: CivicsBlock;
  /** What the region calls its government (#1557). */
  government?: GovernmentNames | null;
}

/** Words in English and, where the region gives them, Spanish (#1557). */
export interface LocalizedText {
  en: string;
  es?: string | null;
}

/** What the region calls its legislature's chambers and its county boards. */
export interface GovernmentNames {
  chambers: {
    districtType: "STATE_ASSEMBLY_DISTRICT" | "STATE_SENATE_DISTRICT";
    chamber: LocalizedText;
    member: LocalizedText;
  }[];
  countyBoard?: { name: LocalizedText; member: LocalizedText } | null;
}

/**
 * AI-segmented ToC anchor into Proposition.fullText, used by
 * SegmentedFullText to render collapsible sections with a sticky sidebar.
 */
export interface PropositionAnalysisSection {
  heading: string;
  startOffset: number;
  endOffset: number;
}

/**
 * A single AI-derived claim with a citation range into fullText. Rendered
 * as an inline footnote next to analysis content; clicking scrolls to the
 * attributed range in the Deep Dive layer and highlights it.
 */
export interface PropositionAnalysisClaim {
  claim: string;
  /** Which analysis field the claim backs (keyProvisions, fiscalImpact, etc.). */
  field: string;
  sourceStart: number;
  sourceEnd: number;
  /**
   * The passage quoted verbatim from the source (#1212). Offsets above are
   * derived from it, so this is what the reader should be shown — "chars
   * 1432-1587" tells a voter nothing.
   *
   * Absent on analyses generated under the older offsets contract.
   */
  sourceQuote?: string;
  /** True when the citation was verified by locating the quote in the source. */
  verified?: boolean;
  confidence?: string;
}

export interface PropositionExistingVsProposed {
  current: string;
  proposed: string;
}

export interface Proposition {
  id: string;
  externalId: string;
  title: string;
  summary: string;
  fullText?: string;
  status: PropositionStatus;
  electionDate?: string;
  sourceUrl?: string;

  analysisSummary?: string;
  keyProvisions?: string[];
  fiscalImpact?: string;
  yesOutcome?: string;
  noOutcome?: string;
  existingVsProposed?: PropositionExistingVsProposed;
  analysisSections?: PropositionAnalysisSection[];
  analysisClaims?: PropositionAnalysisClaim[];
  analysisSource?: string;
  analysisGeneratedAt?: string;
  /** How the analysis was produced (#1450). */
  analysisProvenance?: AiProvenance | null;
  /**
   * Resolved lifecycle stage id from civics.lifecycleStages — powers the
   * lifecycle progress bar in the proposition detail header. Null when the
   * proposition's status didn't match any stage pattern. See #679.
   */
  lifecycleStageId?: string;

  createdAt: string;
  updatedAt: string;
}

export interface PaginatedPropositions {
  items: Proposition[];
  total: number;
  hasMore: boolean;
}

export interface Meeting {
  id: string;
  externalId: string;
  title: string;
  body: string;
  scheduledAt: string;
  location?: string;
  agendaUrl?: string;
  videoUrl?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PaginatedMeetings {
  items: Meeting[];
  total: number;
  hasMore: boolean;
}

export interface CommitteeAssignment {
  name: string;
  role?: string;
  url?: string;
  legislativeCommitteeId?: string;
}

export interface Representative {
  id: string;
  externalId: string;
  name: string;
  chamber: string;
  district: string;
  party?: string;
  photoUrl?: string;
  contactInfo?: ContactInfo;
  committees?: CommitteeAssignment[];
  committeesSummary?: string;
  bio?: string;
  bioSource?: string;
  bioClaims?: BioClaim[];
  /** AI-generated 2-3 sentence summary of recent legislative activity. Issue #665. */
  activitySummary?: string;
  activitySummaryGeneratedAt?: string;
  activitySummaryWindowDays?: number;
  /** Receipts (#1450); loaded by the detail query only. */
  bioProvenance?: AiProvenance | null;
  committeesSummaryProvenance?: AiProvenance | null;
  activitySummaryProvenance?: AiProvenance | null;
  /** The page this member was read from (#1561); detail query only. */
  sourceUrl?: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Per-sentence attribution for an AI-generated bio. See #602.
 */
export interface BioClaim {
  sentence: string;
  /** "source" (from authoritative input) or "training" (from LLM training data). */
  origin: string;
  sourceField?: string | null;
  sourceHint?: string | null;
  /** "high" or "medium" — the LLM's self-reported confidence. */
  confidence?: string;
}

export interface Office {
  name: string;
  address?: string;
  phone?: string;
  fax?: string;
}

export interface ContactInfo {
  email?: string;
  website?: string;
  offices?: Office[];
}

export interface PaginatedRepresentatives {
  items: Representative[];
  total: number;
  hasMore: boolean;
}

export interface Committee {
  id: string;
  externalId: string;
  name: string;
  type: string;
  candidateName?: string;
  candidateOffice?: string;
  propositionId?: string;
  party?: string;
  status: string;
  sourceSystem: string;
  sourceUrl?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PaginatedCommittees {
  items: Committee[];
  total: number;
  hasMore: boolean;
}

export interface LegislativeCommittee {
  id: string;
  externalId: string;
  name: string;
  chamber: string;
  url?: string;
  description?: string;
  memberCount: number;
}

export interface PaginatedLegislativeCommittees {
  items: LegislativeCommittee[];
  total: number;
  hasMore: boolean;
}

export interface LegislativeCommitteeMember {
  representativeId: string;
  name: string;
  role?: string;
  party?: string;
  photoUrl?: string;
}

export interface LegislativeCommitteeHearing {
  id: string;
  title: string;
  scheduledAt: string;
  agendaUrl?: string;
}

export interface LegislativeCommitteeDetail {
  id: string;
  externalId: string;
  name: string;
  chamber: string;
  url?: string;
  description?: string;
  memberCount: number;
  members: LegislativeCommitteeMember[];
  hearings: LegislativeCommitteeHearing[];
  /** AI-generated 2-3 sentence summary of recent committee activity. Issue #665. */
  activitySummary?: string;
  activitySummaryGeneratedAt?: string;
  activitySummaryWindowDays?: number;
  /** Receipts (#1450). The description is written from the name alone. */
  descriptionProvenance?: AiProvenance | null;
  activitySummaryProvenance?: AiProvenance | null;
  createdAt: string;
  updatedAt: string;
}

// ============================================
// LEGISLATIVE ACTIONS (issue #665)
// ============================================

/** One discrete legislative action mined from a Minutes document. */
export interface LegislativeAction {
  id: string;
  externalId: string;
  body: string;
  date: string;
  /**
   * 'presence' | 'committee_hearing' | 'committee_report' |
   * 'amendment' | 'engrossment' | 'enrollment' | 'resolution' |
   * 'vote' (V2) | 'speech' (V2)
   */
  actionType: string;
  /** 'yes' | 'no' | 'abstain' | 'absent' — null for non-vote actions in V1. */
  position?: string;
  text?: string;
  passageStart?: number;
  passageEnd?: number;
  rawSubject?: string;
  representativeId?: string;
  propositionId?: string;
  billId?: string;
  committeeId?: string;
  minutesId: string;
  minutesExternalId: string;
}

export interface PaginatedLegislativeActions {
  items: LegislativeAction[];
  total: number;
  hasMore: boolean;
}

// ============================================
// MINUTES AI SYNOPSIS + CLAIMS (issue #932 — data from #813 / #926)
// ============================================

/**
 * Category of a minutes summary claim. GraphQL `MinutesClaimKind` enum —
 * the wire value is the SCREAMING_SNAKE key (backend maps to lowercase).
 */
export type MinutesClaimKind =
  | "DECISION"
  | "CONCERN"
  | "CONTROVERSY"
  | "PUBLIC_COMMENT"
  | "DISCLOSURE";

/** Severity of a flagged minutes concern. GraphQL `ClaimSeverity` enum. */
export type ClaimSeverity = "LOW" | "MEDIUM" | "HIGH";

/** Citation anchoring a claim back into the minutes source text. */
export interface MinutesSummaryCitation {
  /** Optional page/section hint from the PDF, e.g. "p. 12". */
  pageHint?: string;
  /** Verbatim supporting quote from the minutes text. */
  quote?: string;
}

/**
 * A structured decision or flagged concern extracted from a minutes
 * document by MinutesSummaryService (#813). Rendered as a per-claim row
 * (kind badge + severity + citation + bill links) mirroring BioClaims.
 */
export interface MinutesSummaryClaim {
  kind: MinutesClaimKind;
  /** Short headline, e.g. "Voted 5-2 to advance AB 1234". */
  title: string;
  /** 1-2 sentence plain-language context. */
  detail: string;
  citation: MinutesSummaryCitation;
  /** External IDs of bills referenced — link to bill pages. */
  billRefs: string[];
  severity?: ClaimSeverity;
}

/**
 * A meeting-minutes / journal document with its AI synopsis + claims (#813).
 * `summary` is null and `claims` empty until MinutesSummaryService runs.
 */
export interface Minutes {
  id: string;
  externalId: string;
  /** "Assembly" | "Senate". */
  body: string;
  date: string;
  /** Plain-English synopsis — null until generated. */
  summary?: string | null;
  claims: MinutesSummaryClaim[];
  sourceUrl: string;
  pageCount?: number;
  parsedAt?: string;
  /** How `summary` and its claims were produced (#1450). */
  summaryProvenance?: AiProvenance | null;
}

/** Result shape for GET_MINUTES (nullable — id may not resolve). */
export interface MinutesData {
  minutes: Minutes | null;
}

/**
 * At-a-glance counters for the rep detail page Layer 3
 * ("What They've Done"). Drives the top-of-L3 stats grid.
 */
export interface RepresentativeActivityStats {
  presentSessionDays: number;
  totalSessionDays: number;
  absenceDays: number;
  amendments: number;
  committeeHearings: number;
  committeeReports: number;
  resolutions: number;
  votes: number;
  speeches: number;
}

/**
 * At-a-glance counters for the legislative committee detail page
 * Layer 3 ("Activity"). Drives the top-of-L3 stats grid.
 */
export interface CommitteeActivityStats {
  hearings: number;
  reports: number;
  amendments: number;
  distinctBills: number;
}

/** Verbatim passage from Minutes.rawText for an action. */
export interface MinutesPassage {
  actionId: string;
  minutesExternalId: string;
  body: string;
  date: string;
  sourceUrl: string;
  passageStart: number;
  passageEnd: number;
  passageText: string;
  sectionContext?: string;
}

export interface Contribution {
  id: string;
  externalId: string;
  committeeId: string;
  donorName: string;
  donorType: string;
  donorCity?: string;
  donorState?: string;
  amount: number;
  date: string;
  electionType?: string;
  contributionType?: string;
  sourceSystem: string;
  createdAt: string;
  updatedAt: string;
}

export interface PaginatedContributions {
  items: Contribution[];
  total: number;
  hasMore: boolean;
}

export interface Expenditure {
  id: string;
  externalId: string;
  committeeId: string;
  /** Blank on 3.8M CAL-ACCESS rows — the filer reported none (#991). */
  payeeName?: string | null;
  amount: number;
  /** Blank on 5.2M CAL-ACCESS rows — the filer reported none (#991). */
  date?: string | null;
  purposeDescription?: string;
  expenditureCode?: string;
  candidateName?: string;
  propositionTitle?: string;
  supportOrOppose?: string;
  sourceSystem: string;
  createdAt: string;
  updatedAt: string;
}

export interface PaginatedExpenditures {
  items: Expenditure[];
  total: number;
  hasMore: boolean;
}

export interface IndependentExpenditure {
  id: string;
  externalId: string;
  committeeId: string;
  committeeName: string;
  candidateName?: string;
  propositionTitle?: string;
  supportOrOppose: string;
  amount: number;
  date: string;
  electionDate?: string;
  description?: string;
  sourceSystem: string;
  createdAt: string;
  updatedAt: string;
}

export interface PaginatedIndependentExpenditures {
  items: IndependentExpenditure[];
  total: number;
  hasMore: boolean;
}

export interface SyncResult {
  dataType: DataType;
  itemsProcessed: number;
  itemsCreated: number;
  itemsUpdated: number;
  itemsSkipped: number;
  errors: string[];
  syncedAt: string;
}

// ============================================
// Query Response Types
// ============================================

export interface RegionInfoData {
  regionInfo: RegionInfo;
}

export interface PropositionsData {
  propositions: PaginatedPropositions;
}

export interface PropositionData {
  proposition: Proposition | null;
}

export interface MeetingsData {
  meetings: PaginatedMeetings;
}

export interface MeetingData {
  meeting: Meeting | null;
}

export interface RepresentativesData {
  representatives: PaginatedRepresentatives;
}

export interface RepresentativeData {
  representative: Representative | null;
}

export interface CommitteesData {
  committees: PaginatedCommittees;
}

export interface CommitteeData {
  committee: Committee | null;
}

export interface LegislativeCommitteesData {
  legislativeCommittees: PaginatedLegislativeCommittees;
}

export interface LegislativeCommitteeData {
  legislativeCommittee: LegislativeCommitteeDetail | null;
}

export interface ContributionsData {
  contributions: PaginatedContributions;
}

export interface ContributionData {
  contribution: Contribution | null;
}

export interface ExpendituresData {
  expenditures: PaginatedExpenditures;
}

export interface ExpenditureData {
  expenditure: Expenditure | null;
}

export interface IndependentExpendituresData {
  independentExpenditures: PaginatedIndependentExpenditures;
}

export interface IndependentExpenditureData {
  independentExpenditure: IndependentExpenditure | null;
}

export interface SyncAllData {
  syncAll: SyncResult[];
}

export interface SyncDataTypeData {
  syncDataType: SyncResult;
}

// ============================================
// Variables Types
// ============================================

export interface PaginationVars {
  skip?: number;
  take?: number;
}

export interface RepresentativesVars extends PaginationVars {
  chamber?: string;
}

export interface IdVars {
  id: string;
}

export interface CommitteesVars extends PaginationVars {
  sourceSystem?: string;
}

export interface LegislativeCommitteesVars extends PaginationVars {
  chamber?: string;
}

export interface ContributionsVars extends PaginationVars {
  committeeId?: string;
  sourceSystem?: string;
}

export interface ExpendituresVars extends PaginationVars {
  committeeId?: string;
  sourceSystem?: string;
}

export interface IndependentExpendituresVars extends PaginationVars {
  committeeId?: string;
  supportOrOppose?: string;
  sourceSystem?: string;
}

export interface SyncDataTypeVars {
  dataType: DataType;
}

// ============================================
// Queries
// ============================================

const CIVIC_TEXT_FIELDS = gql`
  fragment CivicTextFields on CivicText {
    verbatim
    plainLanguage
    sourceUrl
  }
`;

export const GET_REGION_INFO = gql`
  ${CIVIC_TEXT_FIELDS}
  query GetRegionInfo {
    regionInfo {
      id
      name
      description
      timezone
      dataSourceUrls
      supportedDataTypes
      government {
        chambers {
          districtType
          chamber { en es }
          member { en es }
        }
        countyBoard {
          name { en es }
          member { en es }
        }
      }
      civics {
        chambers {
          name
          abbreviation
          size
          termYears
          leadershipRoles
          description {
            ...CivicTextFields
          }
        }
        measureTypes {
          code
          name
          chamber
          votingThreshold
          reachesGovernor
          purpose {
            ...CivicTextFields
          }
          lifecycleStageIds
        }
        lifecycleStages {
          id
          name {
            ...CivicTextFields
          }
          shortDescription {
            ...CivicTextFields
          }
          longDescription {
            ...CivicTextFields
          }
          statusStringPatterns
          citizenAction {
            verb
            label {
              ...CivicTextFields
            }
            url
            urgency
          }
        }
        sessionScheme {
          cadence
          namingPattern
          description {
            ...CivicTextFields
          }
        }
        glossary {
          term
          slug
          definition {
            ...CivicTextFields
          }
          longDefinition {
            ...CivicTextFields
          }
          relatedTerms
        }
        sources { ${AI_PROVENANCE_FIELDS} }
      }
    }
  }
`;

export interface PropositionsVars {
  skip?: number;
  take?: number;
  /** Full-text search; switches server ordering to relevance (#1155). */
  search?: string;
  status?: PropositionStatus;
  electionYear?: number;
}

export const GET_PROPOSITIONS = gql`
  query GetPropositions(
    $skip: Int
    $take: Int
    $search: String
    $status: PropositionStatus
    $electionYear: Int
  ) {
    propositions(
      skip: $skip
      take: $take
      search: $search
      status: $status
      electionYear: $electionYear
    ) {
      items {
        id
        externalId
        title
        summary
        analysisSummary
        status
        electionDate
        sourceUrl
        createdAt
        updatedAt
      }
      total
      hasMore
    }
  }
`;

export const GET_PROPOSITION = gql`
  query GetProposition($id: ID!) {
    proposition(id: $id) {
      id
      externalId
      title
      summary
      fullText
      status
      electionDate
      sourceUrl
      analysisSummary
      keyProvisions
      fiscalImpact
      yesOutcome
      noOutcome
      existingVsProposed {
        current
        proposed
      }
      analysisSections {
        heading
        startOffset
        endOffset
      }
      analysisClaims {
        claim
        field
        sourceStart
        sourceEnd
        sourceQuote
        verified
        confidence
      }
      analysisSource
      analysisGeneratedAt
      analysisProvenance { ${AI_PROVENANCE_FIELDS} }
      lifecycleStageId
      createdAt
      updatedAt
    }
  }
`;

/**
 * What a funding total rests on (#991). Three kinds of uncertainty, kept
 * separate because they are different facts about different totals:
 *
 * - `undated*` / `unattributed*` — money that IS inside `totalSpent` and that
 *   we cannot fully describe. **Never sum these two**: a row missing both a
 *   date and a payee is counted in each.
 * - `unitemizedAmount` — money that is NOT inside `totalRaised` at all,
 *   reported only on a Form 460 summary line with no detail behind it.
 */
export interface FundingBasis {
  undatedAmount: number;
  undatedCount: number;
  unattributedAmount: number;
  unattributedCount: number;
  unitemizedAmount: number;
  /**
   * Filings reconciled against their summary totals. Zero means
   * `unitemizedAmount` was never checked, not that nothing was hidden.
   */
  reconciledFilings?: number;
  /** `last-modified` of the source export; null when unrecorded. */
  asOfSource?: string | null;
  /**
   * False when the backend did not compute these numbers. The zeros then mean
   * "nobody looked", not "nothing is missing", and must not render as an
   * all-clear.
   */
  measured?: boolean;
}

/** A single donor's aggregated giving to one side of a measure. */
export interface TopDonor {
  donorName: string;
  totalAmount: number;
  contributionCount: number;
}

/** Compact summary of a primarily-formed committee for a measure. */
export interface CommitteeSummaryFunding {
  id: string;
  name: string;
  totalRaised: number;
}

/** Funding totals for one side (support or oppose) of a ballot measure. */
export interface SidedFunding {
  totalRaised: number;
  totalSpent: number;
  donorCount: number;
  committeeCount: number;
  topDonors: TopDonor[];
  primaryCommittees: CommitteeSummaryFunding[];
  basis: FundingBasis;
}

/** Aggregated funding for a single proposition. */
export interface PropositionFunding {
  propositionId: string;
  asOf: string;
  support: SidedFunding;
  oppose: SidedFunding;
}

export interface PropositionFundingData {
  propositionFunding: PropositionFunding | null;
}

export interface PropositionIdVars {
  propositionId: string;
}

export const GET_PROPOSITION_FUNDING = gql`
  query GetPropositionFunding($propositionId: ID!) {
    propositionFunding(propositionId: $propositionId) {
      propositionId
      asOf
      support {
        totalRaised
        totalSpent
        donorCount
        committeeCount
        topDonors {
          donorName
          totalAmount
          contributionCount
        }
        primaryCommittees {
          id
          name
          totalRaised
        }
        basis {
          undatedAmount
          undatedCount
          unattributedAmount
          unattributedCount
          unitemizedAmount
          reconciledFilings
          asOfSource
          measured
        }
      }
      oppose {
        totalRaised
        totalSpent
        donorCount
        committeeCount
        topDonors {
          donorName
          totalAmount
          contributionCount
        }
        primaryCommittees {
          id
          name
          totalRaised
        }
        basis {
          undatedAmount
          undatedCount
          unattributedAmount
          unattributedCount
          unitemizedAmount
          reconciledFilings
          asOfSource
          measured
        }
      }
    }
  }
`;

// ============================================
// REPRESENTATIVE FUNDING — the money trail (issue #943 / epic #936)
// ============================================

/** Aggregated giving by donor employer — the industry / conflict-of-interest lens. */
export interface FinanceTopEmployer {
  employer: string;
  totalAmount: number;
  contributionCount: number;
}

/**
 * Campaign finance aggregated across the committees linked to a representative
 * (by the candidate-committee linker, #941). Empty-shaped until a rep has
 * linked committees + a finance sync has run.
 */
export interface RepresentativeFunding {
  representativeId: string;
  asOf: string;
  totalRaised: number;
  totalSpent: number;
  donorCount: number;
  committeeCount: number;
  topDonors: TopDonor[];
  topEmployers: FinanceTopEmployer[];
  committees: CommitteeSummaryFunding[];
  basis: FundingBasis;
}

export interface RepresentativeFundingData {
  representativeFunding: RepresentativeFunding | null;
}

export const GET_REPRESENTATIVE_FUNDING = gql`
  query GetRepresentativeFunding($id: ID!) {
    representativeFunding(id: $id) {
      representativeId
      asOf
      totalRaised
      totalSpent
      donorCount
      committeeCount
      topDonors {
        donorName
        totalAmount
        contributionCount
      }
      topEmployers {
        employer
        totalAmount
        contributionCount
      }
      committees {
        id
        name
        totalRaised
      }
      basis {
        undatedAmount
        undatedCount
        unattributedAmount
        unattributedCount
        unitemizedAmount
        reconciledFilings
        asOfSource
        measured
      }
    }
  }
`;

export const REGENERATE_PROPOSITION_ANALYSIS = gql`
  mutation RegeneratePropositionAnalysis($id: ID!) {
    regeneratePropositionAnalysis(id: $id) {
      id
      analysisSummary
      keyProvisions
      fiscalImpact
      yesOutcome
      noOutcome
      existingVsProposed {
        current
        proposed
      }
      analysisSections {
        heading
        startOffset
        endOffset
      }
      analysisClaims {
        claim
        field
        sourceStart
        sourceEnd
        sourceQuote
        verified
        confidence
      }
      analysisSource
      analysisGeneratedAt
      analysisProvenance { ${AI_PROVENANCE_FIELDS} }
    }
  }
`;

export const GET_MEETINGS = gql`
  query GetMeetings($skip: Int, $take: Int) {
    meetings(skip: $skip, take: $take) {
      items {
        id
        externalId
        title
        body
        scheduledAt
        location
        agendaUrl
        videoUrl
        createdAt
        updatedAt
      }
      total
      hasMore
    }
  }
`;

export const GET_MEETING = gql`
  query GetMeeting($id: ID!) {
    meeting(id: $id) {
      id
      externalId
      title
      body
      scheduledAt
      location
      agendaUrl
      videoUrl
      createdAt
      updatedAt
    }
  }
`;

export const GET_REPRESENTATIVES = gql`
  query GetRepresentatives($skip: Int, $take: Int, $chamber: String) {
    representatives(skip: $skip, take: $take, chamber: $chamber) {
      items {
        id
        externalId
        name
        chamber
        district
        party
        photoUrl
        contactInfo {
          email
          website
          offices {
            name
            address
            phone
            fax
          }
        }
        createdAt
        updatedAt
      }
      total
      hasMore
    }
  }
`;

export const GET_REPRESENTATIVE = gql`
  query GetRepresentative($id: ID!) {
    representative(id: $id) {
      id
      externalId
      name
      chamber
      district
      party
      photoUrl
      contactInfo {
        email
        website
        offices {
          name
          address
          phone
          fax
        }
      }
      committees {
        name
        role
        url
        legislativeCommitteeId
      }
      committeesSummary
      bio
      bioSource
      bioClaims {
        sentence
        origin
        sourceField
        sourceHint
        confidence
      }
      activitySummary
      activitySummaryGeneratedAt
      activitySummaryWindowDays
      bioProvenance { ${AI_PROVENANCE_FIELDS} }
      committeesSummaryProvenance { ${AI_PROVENANCE_FIELDS} }
      activitySummaryProvenance { ${AI_PROVENANCE_FIELDS} }
      sourceUrl
      createdAt
      updatedAt
    }
  }
`;

export const GET_REPRESENTATIVES_BY_DISTRICTS = gql`
  query GetRepresentativesByDistricts(
    $congressionalDistrict: String
    $stateSenatorialDistrict: String
    $stateAssemblyDistrict: String
    $countyRegionId: String
  ) {
    representativesByDistricts(
      congressionalDistrict: $congressionalDistrict
      stateSenatorialDistrict: $stateSenatorialDistrict
      stateAssemblyDistrict: $stateAssemblyDistrict
      countyRegionId: $countyRegionId
    ) {
      id
      name
      chamber
      district
      party
      photoUrl
    }
  }
`;

export interface RepresentativesByDistrictsData {
  representativesByDistricts: Representative[];
}

export const GET_COUNTY_REPRESENTATIVES = gql`
  query GetCountyRepresentatives($countyRegionId: String!) {
    countyRepresentatives(countyRegionId: $countyRegionId) {
      id
      name
      chamber
      district
      party
      photoUrl
    }
  }
`;

export interface CountyRepresentativesData {
  countyRepresentatives: Representative[];
}

export const MY_COUNTY_SUPERVISORS = gql`
  query MyCountySupervisors {
    myCountySupervisors {
      id
      name
      chamber
      district
      party
      photoUrl
    }
  }
`;

export interface MyCountySupervisorsData {
  myCountySupervisors: Representative[];
}

/**
 * `myCountySupervisors` for a visitor without an account (#1456), from the
 * district ids their device kept. Run with `fetchPolicy: "no-cache"`: the
 * persisted Apollo cache must not become a second copy of their location.
 */
export const COUNTY_SUPERVISORS_AT = gql`
  query CountySupervisorsAt($ids: [ID!]!) {
    countySupervisorsAt(ids: $ids) {
      id
      name
      chamber
      district
      party
      photoUrl
    }
  }
`;

export interface CountySupervisorsAtData {
  countySupervisorsAt: Representative[];
}

// ============================================
// Campaign Finance Queries
// ============================================

export const GET_COMMITTEES = gql`
  query GetCommittees($skip: Int, $take: Int, $sourceSystem: String) {
    committees(skip: $skip, take: $take, sourceSystem: $sourceSystem) {
      items {
        id
        externalId
        name
        type
        candidateName
        candidateOffice
        propositionId
        party
        status
        sourceSystem
        sourceUrl
        createdAt
        updatedAt
      }
      total
      hasMore
    }
  }
`;

export const GET_COMMITTEE = gql`
  query GetCommittee($id: ID!) {
    committee(id: $id) {
      id
      externalId
      name
      type
      candidateName
      candidateOffice
      propositionId
      party
      status
      sourceSystem
      sourceUrl
      createdAt
      updatedAt
    }
  }
`;

export const GET_LEGISLATIVE_COMMITTEES = gql`
  query GetLegislativeCommittees(
    $skip: Int
    $take: Int
    $chamber: String
    $nameFilter: String
  ) {
    legislativeCommittees(
      skip: $skip
      take: $take
      chamber: $chamber
      nameFilter: $nameFilter
    ) {
      items {
        id
        externalId
        name
        chamber
        url
        description
        memberCount
      }
      total
      hasMore
    }
  }
`;

export const GET_LEGISLATIVE_COMMITTEE = gql`
  query GetLegislativeCommittee($id: ID!) {
    legislativeCommittee(id: $id) {
      id
      externalId
      name
      chamber
      url
      description
      memberCount
      members {
        representativeId
        name
        role
        party
        photoUrl
      }
      hearings {
        id
        title
        scheduledAt
        agendaUrl
      }
      activitySummary
      activitySummaryGeneratedAt
      activitySummaryWindowDays
      descriptionProvenance { ${AI_PROVENANCE_FIELDS} }
      activitySummaryProvenance { ${AI_PROVENANCE_FIELDS} }
      createdAt
      updatedAt
    }
  }
`;

export const GET_CONTRIBUTIONS = gql`
  query GetContributions(
    $skip: Int
    $take: Int
    $committeeId: String
    $sourceSystem: String
  ) {
    contributions(
      skip: $skip
      take: $take
      committeeId: $committeeId
      sourceSystem: $sourceSystem
    ) {
      items {
        id
        externalId
        committeeId
        donorName
        donorType
        amount
        date
        sourceSystem
        createdAt
        updatedAt
      }
      total
      hasMore
    }
  }
`;

export const GET_CONTRIBUTION = gql`
  query GetContribution($id: ID!) {
    contribution(id: $id) {
      id
      externalId
      committeeId
      donorName
      donorType
      donorCity
      donorState
      amount
      date
      electionType
      contributionType
      sourceSystem
      createdAt
      updatedAt
    }
  }
`;

export const GET_EXPENDITURES = gql`
  query GetExpenditures(
    $skip: Int
    $take: Int
    $committeeId: String
    $sourceSystem: String
  ) {
    expenditures(
      skip: $skip
      take: $take
      committeeId: $committeeId
      sourceSystem: $sourceSystem
    ) {
      items {
        id
        externalId
        committeeId
        payeeName
        amount
        date
        purposeDescription
        supportOrOppose
        sourceSystem
        createdAt
        updatedAt
      }
      total
      hasMore
    }
  }
`;

export const GET_EXPENDITURE = gql`
  query GetExpenditure($id: ID!) {
    expenditure(id: $id) {
      id
      externalId
      committeeId
      payeeName
      amount
      date
      purposeDescription
      expenditureCode
      candidateName
      propositionTitle
      supportOrOppose
      sourceSystem
      createdAt
      updatedAt
    }
  }
`;

export const GET_INDEPENDENT_EXPENDITURES = gql`
  query GetIndependentExpenditures(
    $skip: Int
    $take: Int
    $committeeId: String
    $supportOrOppose: String
    $sourceSystem: String
  ) {
    independentExpenditures(
      skip: $skip
      take: $take
      committeeId: $committeeId
      supportOrOppose: $supportOrOppose
      sourceSystem: $sourceSystem
    ) {
      items {
        id
        externalId
        committeeId
        committeeName
        candidateName
        propositionTitle
        supportOrOppose
        amount
        date
        sourceSystem
        createdAt
        updatedAt
      }
      total
      hasMore
    }
  }
`;

export const GET_INDEPENDENT_EXPENDITURE = gql`
  query GetIndependentExpenditure($id: ID!) {
    independentExpenditure(id: $id) {
      id
      externalId
      committeeId
      committeeName
      candidateName
      propositionTitle
      supportOrOppose
      amount
      date
      electionDate
      description
      sourceSystem
      createdAt
      updatedAt
    }
  }
`;

// ============================================
// Mutations
// ============================================

// SYNC_ALL / SYNC_DATA_TYPE removed in #1181: `Mutation.syncAll` and
// `Mutation.syncDataType` no longer exist on the region subgraph — sync moved
// to `syncRegionData` on the region worker. Both documents were referenced by
// nothing and would have failed the moment anyone wired them up.

// ============================================
// LEGISLATIVE ACTIONS (issue #665)
// ============================================

export const GET_REP_ACTIVITY_STATS = gql`
  query GetRepresentativeActivityStats($id: ID!, $sinceDays: Int) {
    representativeActivityStats(id: $id, sinceDays: $sinceDays) {
      presentSessionDays
      totalSessionDays
      absenceDays
      amendments
      committeeHearings
      committeeReports
      resolutions
      votes
      speeches
    }
  }
`;

export const GET_REP_ACTIVITY = gql`
  query GetRepresentativeActivity(
    $id: ID!
    $actionTypes: [String!]
    $includePresenceYes: Boolean
    $skip: Int
    $take: Int
  ) {
    representativeActivity(
      id: $id
      actionTypes: $actionTypes
      includePresenceYes: $includePresenceYes
      skip: $skip
      take: $take
    ) {
      items {
        id
        externalId
        body
        date
        actionType
        position
        text
        passageStart
        passageEnd
        rawSubject
        representativeId
        propositionId
        committeeId
        minutesId
        minutesExternalId
      }
      total
      hasMore
    }
  }
`;

export const GET_MINUTES_PASSAGE = gql`
  query GetMinutesPassage($actionId: ID!) {
    minutesPassage(actionId: $actionId) {
      actionId
      minutesExternalId
      body
      date
      sourceUrl
      passageStart
      passageEnd
      passageText
      sectionContext
    }
  }
`;

/**
 * A single minutes / journal document with its AI synopsis + structured
 * claims (#813). Lazy-loaded on demand from an ActionCard when the action
 * carries a `minutesId`. Reuses the shared `IdVars` variables type.
 */
export const GET_MINUTES = gql`
  query GetMinutes($id: ID!) {
    minutes(id: $id) {
      id
      summary
      summaryProvenance { ${AI_PROVENANCE_FIELDS} }
      claims {
        kind
        title
        detail
        severity
        billRefs
        citation {
          pageHint
          quote
        }
      }
    }
  }
`;

export const GET_COMMITTEE_ACTIVITY_STATS = gql`
  query GetCommitteeActivityStats($committeeId: ID!, $sinceDays: Int) {
    committeeActivityStats(committeeId: $committeeId, sinceDays: $sinceDays) {
      hearings
      reports
      amendments
      distinctBills
    }
  }
`;

export const GET_COMMITTEE_ACTIVITY = gql`
  query GetCommitteeActivity(
    $committeeId: ID!
    $actionTypes: [String!]
    $skip: Int
    $take: Int
  ) {
    committeeActivity(
      committeeId: $committeeId
      actionTypes: $actionTypes
      skip: $skip
      take: $take
    ) {
      items {
        id
        externalId
        body
        date
        actionType
        position
        text
        passageStart
        passageEnd
        rawSubject
        representativeId
        propositionId
        committeeId
        minutesId
        minutesExternalId
      }
      total
      hasMore
    }
  }
`;

export const GET_BILL_ACTIVITY = gql`
  query GetBillActivity(
    $billId: ID!
    $actionTypes: [String!]
    $skip: Int
    $take: Int
  ) {
    billActivity(
      billId: $billId
      actionTypes: $actionTypes
      skip: $skip
      take: $take
    ) {
      items {
        id
        externalId
        body
        date
        actionType
        position
        text
        passageStart
        passageEnd
        rawSubject
        representativeId
        propositionId
        billId
        committeeId
        minutesId
        minutesExternalId
      }
      total
      hasMore
    }
  }
`;

// ============================================
// BILLS (issue #686)
// ============================================

export interface BillVote {
  id: string;
  representativeName: string;
  representativeId?: string;
  chamber: string;
  voteDate: string;
  /** yes | no | abstain | absent | excused | no_vote */
  position: string;
  motionText?: string;
  sourceUrl: string;
}

export interface BillCoAuthor {
  representativeId?: string;
  name: string;
  /** "principal coauthor" | "coauthor" */
  coAuthorType?: string;
}

export interface BillAiFiscalImpact {
  /** none | low | medium | high */
  level: string;
  summary: string;
}

/**
 * Structured AI summary for a bill. Null when the bill has not yet been
 * enriched, or when the LLM emitted `{ skip: true }` for garbled input.
 * See `BillAiSummaryModel` on the backend.
 */
export interface BillAiSummary {
  plainEnglishSummary: string;
  topics: string[];
  whoItAffects: string[];
  fiscalImpact: BillAiFiscalImpact;
  stakeholderImpact: string;
}

export interface Bill {
  id: string;
  externalId: string;
  billNumber: string;
  sessionYear: string;
  measureTypeCode: string;
  title: string;
  subject?: string;
  status?: string;
  currentStageId?: string;
  lastAction?: string;
  lastActionDate?: string;
  fiscalImpact?: string;
  fullTextUrl?: string;
  authorId?: string;
  authorName?: string;
  sourceUrl: string;
  extractedAt: string;
  createdAt: string;
  updatedAt: string;
  isDead: boolean;
  isActive: boolean;
  votes: BillVote[];
  coAuthors: BillCoAuthor[];
  aiSummary?: BillAiSummary | null;
  /** How `aiSummary` was produced (#1450). */
  aiSummaryProvenance?: AiProvenance | null;
}

/**
 * Where a bill's plain-English summary stands (D7). Mirrors the backend
 * `BillSummaryStatus` enum.
 */
export type BillSummaryStatus =
  | "CURRENT"
  | "STALE"
  | "MISSING"
  | "PENDING"
  | "UNAVAILABLE";

/** Mirrors the backend `BillLifecycle` enum (#747). */
export enum BillLifecycle {
  ACTIVE = "ACTIVE",
  INACTIVE = "INACTIVE",
  ALL = "ALL",
}

export interface PaginatedBills {
  items: Bill[];
  total: number;
  hasMore: boolean;
}

export interface BillsData {
  bills: PaginatedBills;
}

export interface BillData {
  bill: Bill | null;
}

export interface BillsVars {
  skip?: number;
  take?: number;
  measureTypeCode?: string;
  sessionYear?: string;
  authorId?: string;
  committeeId?: string;
  coAuthorId?: string;
  /** Defaults to ACTIVE server-side when omitted. See #747. */
  lifecycle?: BillLifecycle;
  /** Full-text search; switches server ordering to relevance (#1155). */
  search?: string;
}

export interface BillIdVars {
  id: string;
}

const BILL_VOTE_FIELDS = gql`
  fragment BillVoteFields on BillVote {
    id
    representativeName
    representativeId
    chamber
    voteDate
    position
    motionText
    sourceUrl
  }
`;

const BILL_CO_AUTHOR_FIELDS = gql`
  fragment BillCoAuthorFields on BillCoAuthor {
    representativeId
    name
    coAuthorType
  }
`;

export const GET_BILLS = gql`
  query GetBills(
    $skip: Int
    $take: Int
    $measureTypeCode: String
    $sessionYear: String
    $authorId: ID
    $committeeId: ID
    $coAuthorId: ID
    $lifecycle: BillLifecycle
    $search: String
  ) {
    bills(
      skip: $skip
      take: $take
      measureTypeCode: $measureTypeCode
      sessionYear: $sessionYear
      authorId: $authorId
      committeeId: $committeeId
      coAuthorId: $coAuthorId
      lifecycle: $lifecycle
      search: $search
    ) {
      items {
        id
        externalId
        billNumber
        sessionYear
        measureTypeCode
        title
        subject
        status
        currentStageId
        lastAction
        lastActionDate
        authorId
        authorName
        sourceUrl
        updatedAt
        isDead
        isActive
      }
      total
      hasMore
    }
  }
`;

export const GET_BILL = gql`
  ${BILL_VOTE_FIELDS}
  ${BILL_CO_AUTHOR_FIELDS}
  query GetBill($id: ID!) {
    bill(id: $id) {
      id
      externalId
      billNumber
      sessionYear
      measureTypeCode
      title
      subject
      status
      currentStageId
      lastAction
      lastActionDate
      fiscalImpact
      fullTextUrl
      authorId
      authorName
      sourceUrl
      extractedAt
      createdAt
      updatedAt
      isDead
      isActive
      votes {
        ...BillVoteFields
      }
      coAuthors {
        ...BillCoAuthorFields
      }
      aiSummary {
        plainEnglishSummary
        topics
        whoItAffects
        stakeholderImpact
        fiscalImpact {
          level
          summary
        }
      }
      aiSummaryProvenance { ${AI_PROVENANCE_FIELDS} }
    }
  }
`;

/**
 * A bill's summary status, and the summary, for the summary section alone
 * (D7): its own query, so a failure here cannot break the page's `GET_BILL`.
 * Polled while a requested summary is written; normalized on `Bill:id`, so
 * `GET_BILL` picks the summary up without refetching votes.
 */
export const GET_BILL_SUMMARY_STATUS = gql`
  query GetBillSummaryStatus($id: ID!) {
    billSummaryStatus(billId: $id)
    bill(id: $id) {
      id
      aiSummary {
        plainEnglishSummary
        topics
        whoItAffects
        stakeholderImpact
        fiscalImpact {
          level
          summary
        }
      }
      # Polled while a summary is written, and normalised onto the same
      # Bill: the receipt must arrive with the text it describes (#1450).
      aiSummaryProvenance { ${AI_PROVENANCE_FIELDS} }
    }
  }
`;

/** A reader asks for a bill's summary (D7). Returns the new status. */
export const REQUEST_BILL_SUMMARY = gql`
  mutation RequestBillSummary($billId: ID!) {
    requestBillSummary(billId: $billId)
  }
`;

export interface BillSummaryStatusData {
  billSummaryStatus: BillSummaryStatus;
  bill: Pick<Bill, "id" | "aiSummary" | "aiSummaryProvenance"> | null;
}

export interface RequestBillSummaryData {
  requestBillSummary: BillSummaryStatus;
}

export interface RequestBillSummaryVars {
  billId: string;
}

// ============================================
// JURISDICTION TYPES & QUERY (#690)
// ============================================

export type JurisdictionType =
  | "STATE"
  | "CONGRESSIONAL_DISTRICT"
  | "STATE_SENATE_DISTRICT"
  | "STATE_ASSEMBLY_DISTRICT"
  | "COUNTY"
  | "COUNTY_SUPERVISOR_DISTRICT"
  | "CITY"
  | "SCHOOL_DISTRICT_UNIFIED"
  | "SCHOOL_DISTRICT_ELEMENTARY"
  | "SCHOOL_DISTRICT_HIGH"
  | "COMMUNITY_COLLEGE_DISTRICT"
  | "WATER_DISTRICT"
  | "FIRE_DISTRICT"
  | "TRANSIT_DISTRICT"
  | "SPECIAL_DISTRICT";

export type JurisdictionLevel =
  | "FEDERAL"
  | "STATE"
  | "COUNTY"
  | "MUNICIPAL"
  | "DISTRICT";

export interface JurisdictionData {
  id: string;
  fipsCode?: string;
  ocdId?: string;
  name: string;
  type: JurisdictionType;
  level: JurisdictionLevel;
  stateCode: string;
  parent?: {
    id: string;
    name: string;
    type: JurisdictionType;
    level: JurisdictionLevel;
  };
}

export interface UserJurisdictionData {
  resolvedBy: string;
  resolvedAt: string;
  jurisdiction: JurisdictionData;
}

export interface MyJurisdictionsData {
  myJurisdictions: UserJurisdictionData[];
}

/** The jurisdiction fields every region page reads, signed in or not. */
const JURISDICTION_FIELDS = `
  id
  fipsCode
  ocdId
  name
  type
  level
  stateCode
  parent {
    id
    name
    type
    level
  }
`;

/**
 * A visitor's districts, without an account (#1456). A mutation on the
 * server so it can only travel as a POST: an address never sits in a URL.
 * Nothing is stored server-side; the caller keeps the ids on the device.
 */
export const LOCATE_JURISDICTIONS = gql`
  mutation LocateJurisdictions($input: LocateJurisdictionsInput!) {
    locateJurisdictions(input: $input) {
      ${JURISDICTION_FIELDS}
    }
  }
`;

export interface LocateJurisdictionsData {
  locateJurisdictions: JurisdictionData[];
}

export interface LocateJurisdictionsVars {
  input:
    | { point: { lat: number; lng: number } }
    | {
        address: {
          line1: string;
          city: string;
          state: string;
          postalCode: string;
        };
      };
}

/** Rebuilds a returning visitor's districts from the ids their device kept. */
export const JURISDICTIONS_BY_IDS = gql`
  query JurisdictionsByIds($ids: [ID!]!) {
    jurisdictionsByIds(ids: $ids) {
      ${JURISDICTION_FIELDS}
    }
  }
`;

export interface JurisdictionsByIdsData {
  jurisdictionsByIds: JurisdictionData[];
}

export const MY_JURISDICTIONS = gql`
  query MyJurisdictions {
    myJurisdictions {
      resolvedBy
      resolvedAt
      jurisdiction {
        id
        fipsCode
        ocdId
        name
        type
        level
        stateCode
        parent {
          id
          name
          type
          level
        }
      }
    }
  }
`;

// ============================================
// Bill brief — lightweight projection used by the rep-activity
// briefing card (#769) to render "what they've been working on" tags.
// GET_BILL returns ~30 fields including the full aiSummary JSON +
// votes + coauthors — way more than the briefing card needs to show
// a 1-line tag. This narrow projection is what each card pulls.
// ============================================

export interface BillBrief {
  id: string;
  billNumber: string;
  title: string;
}

export interface BillBriefData {
  bill: BillBrief | null;
}

export const GET_BILL_BRIEF = gql`
  query GetBillBrief($id: ID!) {
    bill(id: $id) {
      id
      billNumber
      title
    }
  }
`;

// ============================================
// Region search (#1153/#1154) — unified full-text search + typeahead.
// Snippets carry plain-text highlight markers (SNIPPET_START/END below);
// render them by SPLITTING into React text nodes (see SnippetText) —
// the string is scraped source text and must never reach innerHTML.
// ============================================

/** ts_headline highlight sentinels — must match region-search.service.ts. */
export const SNIPPET_START = "⟪";
export const SNIPPET_END = "⟫";

export type SearchResultType = "BILL" | "PROPOSITION" | "COMMITTEE";
export type SearchSuggestionKind =
  | "DIRECT"
  | "BILL"
  | "PROPOSITION"
  | "COMMITTEE";

export interface SearchSuggestion {
  id: string;
  kind: SearchSuggestionKind;
  label: string;
  sublabel?: string | null;
}

export interface RegionSearchSuggestData {
  regionSearchSuggest: SearchSuggestion[];
}

export interface RegionSearchSuggestVars {
  query: string;
  take?: number;
}

export const REGION_SEARCH_SUGGEST = gql`
  query RegionSearchSuggest($query: String!, $take: Int) {
    regionSearchSuggest(query: $query, take: $take) {
      id
      kind
      label
      sublabel
    }
  }
`;

export interface SearchBillResult {
  __typename: "Bill";
  id: string;
  billNumber: string;
  sessionYear: string;
  measureTypeCode: string;
  title: string;
  authorName?: string | null;
  // No `status`: see the note in REGION_SEARCH — selecting Bill.status
  // alongside PropositionModel.status is invalid GraphQL in this union.
  lastAction?: string | null;
  lastActionDate?: string | null;
  isActive: boolean;
  isDead: boolean;
}

export interface SearchPropositionResult {
  __typename: "PropositionModel";
  id: string;
  externalId: string;
  title: string;
  status: PropositionStatus;
  electionDate?: string | null;
}

/** A legislative committee (#1480): Search is the way to one by name. */
export interface SearchCommitteeResult {
  __typename: "LegislativeCommitteeModel";
  id: string;
  name: string;
  chamber: string;
  memberCount: number;
}

export interface RegionSearchItem {
  result: SearchBillResult | SearchPropositionResult | SearchCommitteeResult;
  snippet?: string | null;
  rank: number;
}

export interface RegionSearchData {
  regionSearch: {
    items: RegionSearchItem[];
    total: number;
    hasMore: boolean;
    /** Corpus-wide matches per type: what the facet chips show. */
    counts: { type: SearchResultType; count: number }[];
  };
}

export interface RegionSearchVars {
  query: string;
  type?: SearchResultType;
  skip?: number;
  take?: number;
}

export const REGION_SEARCH = gql`
  query RegionSearch(
    $query: String!
    $type: SearchResultType
    $skip: Int
    $take: Int
  ) {
    regionSearch(query: $query, type: $type, skip: $skip, take: $take) {
      items {
        rank
        snippet
        result {
          __typename
          # NOTE: do NOT select "status" on Bill here. Bill.status is a
          # String while PropositionModel.status is the PropositionStatus
          # enum, so selecting both under one response name is invalid
          # GraphQL ("Fields 'status' conflict...") and fails the WHOLE
          # query — the page then renders its error state for every search,
          # not just some. Nothing in this union renders a bill status
          # (BillCardHeaderBill keys off isActive/isDead), so it is simply
          # not selected. If one is ever needed, it must be aliased.
          ... on Bill {
            id
            billNumber
            sessionYear
            measureTypeCode
            title
            authorName
            lastAction
            lastActionDate
            isActive
            isDead
          }
          ... on PropositionModel {
            id
            externalId
            title
            status
            electionDate
          }
          ... on LegislativeCommitteeModel {
            id
            name
            chamber
            memberCount
          }
        }
      }
      total
      hasMore
      counts {
        type
        count
      }
    }
  }
`;
