import { gql } from "@apollo/client";
import {
  RELEVANCE_PROVENANCE_FIELDS,
  type RelevanceExplanationProvenance,
} from "./relevance-provenance";

// ============================================
// Personalized bill feed (#743 / #744).
//
// Two queries chain here:
//   1. `myRankingFlags` + `mySignalProfile { interestTags }` from the
//      users service — these are the 20 boolean derivations + the
//      user's declared topics. v1.0 of the federation boundary
//      (planning doc §6.3) requires the frontend to pass these into
//      the feed resolver as arguments; #761 will collapse this into
//      a subgraph-to-subgraph call so the frontend only sees the feed.
//   2. `myPersonalizedBillFeed(input, limit)` from the knowledge
//      service — returns ranked `PersonalizedBillResult[]` with
//      `billId`, `relevanceScore`, and the per-axis breakdown. Bill
//      details (title, summary, status, …) are *not* embedded — the
//      frontend resolves them via region's existing `bill(id)` query
//      one step later (see GET_BILL_BY_ID in `region.ts`).
//
// v1.0 known shape: axes 1–3 (directMaterial / valuesAlignment /
// actionability) are populated; axes 4–7 are placeholder 0.0 until
// the planning-doc §5.1 follow-ups land.
// ============================================

export interface RankingFlags {
  // T1/T2-derived
  isRenter: boolean;
  isHomeowner: boolean;
  isParent: boolean;
  isCaregiver: boolean;
  isStudent: boolean;
  isEducator: boolean;
  isWorker: boolean;
  isBusinessOwner: boolean;
  isUnionMember: boolean;
  isGigWorker: boolean;
  isTransitRider: boolean;
  isDriver: boolean;
  hasSpecialLicense: boolean;
  // T3-derived (masked when noFieldsMode is on)
  hasImmigrationConcern: boolean;
  hasHealthCondition: boolean;
  hasPublicHealthInsurance: boolean;
  isVeteran: boolean;
  hasJusticeInvolvement: boolean;
  isLowIncome: boolean;
  receivesPublicBenefits: boolean;
}

export interface BriefingPrefetchData {
  myRankingFlags: RankingFlags;
  mySignalProfile: { interestTags: string[] } | null;
  /**
   * Used by `BriefingGreeting` (#849 Phase 1) to render a personalized
   * greeting line. Null when the user hasn't shared a name — the
   * greeting falls back to the no-name branch ("Hello, neighbor" /
   * `"Buenos días"`). T1 data so this is safe to surface.
   */
  myProfile: { firstName: string | null } | null;
}

/**
 * Receipts from `triggerMyLlmRerank` — one per entity type (bill,
 * proposition, representative, committee).
 */
export interface LlmRerankReceipt {
  jobId: string;
  status: string;
  entityType: string;
}

export interface TriggerMyLlmRerankData {
  triggerMyLlmRerank: LlmRerankReceipt[];
}

/**
 * Kick off relevance generation for the signed-in user.
 *
 * Enqueues background jobs; the receipts come back immediately and the
 * explanations land in the caches a minute or two later. Nothing in the UI
 * waits on it.
 */
export const TRIGGER_MY_LLM_RERANK = gql`
  mutation TriggerMyLlmRerank($input: PersonalizationInputDto!) {
    triggerMyLlmRerank(input: $input) {
      jobId
      status
      entityType
    }
  }
`;

/** A rerank job lifecycle row, as returned by `myRecentLlmRerankJobs`. */
export interface LlmRerankJobStatus {
  jobId: string;
  status: string;
  enqueuedAt: string | null;
  finishedAt: string | null;
}

export interface MyRecentLlmRerankJobsData {
  myRecentLlmRerankJobs: LlmRerankJobStatus[];
}

/**
 * Recent rerank jobs for the signed-in user. Backs the "we're personalizing
 * your briefing" notice, which reports real job state rather than a timer.
 */
export const GET_MY_RECENT_LLM_RERANK_JOBS = gql`
  query MyRecentLlmRerankJobs($limit: Int) {
    myRecentLlmRerankJobs(limit: $limit) {
      jobId
      status
      enqueuedAt
      finishedAt
    }
  }
`;

export const GET_BRIEFING_PREFETCH = gql`
  query BriefingPrefetch {
    myRankingFlags {
      isRenter
      isHomeowner
      isParent
      isCaregiver
      isStudent
      isEducator
      isWorker
      isBusinessOwner
      isUnionMember
      isGigWorker
      isTransitRider
      isDriver
      hasSpecialLicense
      hasImmigrationConcern
      hasHealthCondition
      hasPublicHealthInsurance
      isVeteran
      hasJusticeInvolvement
      isLowIncome
      receivesPublicBenefits
    }
    mySignalProfile {
      interestTags
    }
    myProfile {
      firstName
    }
  }
`;

/**
 * Wire shape of the 7-axis relevance scores produced by the v1.0
 * personalized ranker — shared between bills (#743/#745) and
 * propositions (#771). Re-exported as `BriefingAxisScores` so domain
 * modules can alias it without import-path coupling.
 *
 * Axes 4-7 are placeholder 0.0 in v1.0 (planning doc §5.1 follow-ups).
 *
 * NB: `actionability` carries different per-domain semantics — bills
 * read it as "recent legislative activity / vote window", propositions
 * read it as "election proximity". The wire field is shared so the
 * frontend's `WhyThisPanel` can drive a single i18n key set across
 * sections (`whyThis.axisActionability`). The per-domain interpretation
 * lives in the respective backend scoring service.
 */
export interface BriefingAxisScores {
  /** Axis 1: does this change the user's money, rights, health, services? */
  directMaterial: number;
  /** Axis 2: does it advance or threaten priorities the user declared? */
  valuesAlignment: number;
  /**
   * Axis 3: bills → "is there a vote / comment window the user can
   * affect now?"; propositions → election proximity. Same wire field
   * for shared rendering, different per-domain semantics.
   */
  actionability: number;
  // Axes 4-7 — placeholder 0.0 in v1.0 (planning doc §5.1 follow-ups)
  indirectMaterial: number;
  coalitionSignal: number;
  counterfactual: number;
  noveltyRepetition: number;
}

/**
 * Bill-specific alias for `BriefingAxisScores`. Kept as a separate
 * named export so existing imports of `AxisScores` continue to work.
 */
export type AxisScores = BriefingAxisScores;

/**
 * Backend AxisName enum mirror. Stays in lockstep with
 * `apps/backend/.../models/contributing-signal.model.ts::AxisName`.
 * Only the three v1.0 axes emit signals; axes 4-7 are placeholder
 * zeros until they ship.
 */
export type SignalAxis = "directMaterial" | "valuesAlignment" | "actionability";

/**
 * One structured reason the bill landed on the feed (#750). The
 * frontend's `WhyThisPanel` renders these as bullet points beneath
 * the LLM narrative — citizens see prose, auditors see the structured
 * list. (type, key) maps to a plain-language i18n label; unknown
 * keys fall back to the raw slug so per-region interest taxonomies
 * stay open-set.
 *
 * `isSensitive: true` means the signal was derived from a T3 profile
 * field (veteran, immigration concern, health, etc.) — the panel
 * collapses these to a single neutral label rather than naming the
 * specific trait. Per AC, "show me why" mode (post-MVP) flips this
 * rendering on-demand.
 */
export interface ContributingSignal {
  type: "flag" | "interest_tag" | "actionability";
  key: string;
  axis: SignalAxis;
  isSensitive: boolean;
}

export interface PersonalizedBillResult {
  billId: string;
  relevanceScore: number;
  axisScores: AxisScores;
  /**
   * LLM-written one-sentence "why this matters to you" (#745). Null
   * until the nightly batch job has computed an explanation for this
   * (user, bill) pair, or when the LLM call failed / the validator
   * rejected the output / the per-user token budget capped out.
   * `WhyThisPanel` falls back to the heuristic axis explanation in
   * that case.
   */
  relevanceExplanation?: string | null;
  /** How `relevanceExplanation` was made, for its receipt (#1586). */
  relevanceExplanationProvenance?: RelevanceExplanationProvenance | null;
  /**
   * Top contributing signals (#750). Always present — the resolver
   * field is non-null `[ContributingSignal!]!`; emit an empty array
   * for zero-relevance bills (filtered upstream from the feed).
   * Capped per-axis and globally by the scorer.
   */
  contributingSignals: ContributingSignal[];
  /**
   * Canonical legislature URL for the bill (#750). Surfaces as
   * "Read the source" inside the why-this panel.
   */
  sourceDocumentUrl?: string | null;
}

export interface PersonalizedBillFeedData {
  myPersonalizedBillFeed: PersonalizedBillResult[];
}

export interface PersonalizationInput {
  flags: RankingFlags;
  interestTags: string[];
}

export const GET_MY_PERSONALIZED_BILL_FEED = gql`
  query MyPersonalizedBillFeed($input: PersonalizationInputDto!, $limit: Int!) {
    myPersonalizedBillFeed(input: $input, limit: $limit) {
      billId
      relevanceScore
      relevanceExplanation
      relevanceExplanationProvenance { ${RELEVANCE_PROVENANCE_FIELDS} }
      sourceDocumentUrl
      axisScores {
        directMaterial
        valuesAlignment
        actionability
        indirectMaterial
        coalitionSignal
        counterfactual
        noveltyRepetition
      }
      contributingSignals {
        type
        key
        axis
        isSensitive
      }
    }
  }
`;

/**
 * Personalized briefing-summary paragraph (#849 Phase 2). Returns the
 * LLM-polished 2-3 sentence opening line for `/me/briefing`, or null
 * on any failure path (cache miss + LLM down / validator rejection /
 * malformed output / `{ skip: true }`). The frontend falls back to the
 * Phase 1 deterministic template uniformly on null — see
 * `BriefingGreeting` for the render branch.
 */
export interface BriefingSummaryVars {
  language: string;
  billCount: number;
  repCount: number;
  committeeCount: number;
  propositionCount: number;
  urgentBillCount: number;
  firstName?: string | null;
  topBillTopAxis?: string | null;
}

/**
 * The briefing's opening paragraph with its receipt (#1452), or null when no
 * paragraph was written and the greeting shows its template instead.
 */
export interface BriefingSummaryData {
  myBriefingSummaryResult: {
    text: string;
    provenance: RelevanceExplanationProvenance;
  } | null;
}

export const GET_MY_BRIEFING_SUMMARY = gql`
  query MyBriefingSummary(
    $language: String!
    $billCount: Float!
    $repCount: Float!
    $committeeCount: Float!
    $propositionCount: Float!
    $urgentBillCount: Float!
    $firstName: String
    $topBillTopAxis: String
  ) {
    myBriefingSummaryResult(
      language: $language
      billCount: $billCount
      repCount: $repCount
      committeeCount: $committeeCount
      propositionCount: $propositionCount
      urgentBillCount: $urgentBillCount
      firstName: $firstName
      topBillTopAxis: $topBillTopAxis
    ) {
      text
      provenance {
        ${RELEVANCE_PROVENANCE_FIELDS}
      }
    }
  }
`;

/**
 * Apollo Client auto-decorates every fetched object with `__typename`
 * (and for our RankingFlags it tags it as "RankingFlags"). When that
 * shape is fed back as the `RankingFlagsInputDto` argument of the
 * `myPersonalizedBillFeed` mutation, the InputType validator on the
 * server rejects the extra `__typename` field. Strip it before
 * passing the object back over the wire.
 */
export function stripTypename<T extends object>(obj: T): Omit<T, "__typename"> {
  const rest = { ...obj } as Omit<T, "__typename"> & { __typename?: string };
  delete rest.__typename;
  return rest;
}

/**
 * Convenience: the AC asks for a "Why this matters to you" affordance
 * keyed on the axis scores. This pulls the top-scoring axis to drive
 * the i18n explanation we render today. When #745 ships an LLM-written
 * sentence the frontend stops reading this — but the heuristic stays
 * as a fallback when the LLM is offline or the user opted out.
 */
export function topAxisFor(scores: AxisScores): keyof AxisScores {
  const axes: (keyof AxisScores)[] = [
    "directMaterial",
    "valuesAlignment",
    "actionability",
  ];
  return axes.reduce<keyof AxisScores>(
    (best, axis) => ((scores[axis] ?? 0) > (scores[best] ?? 0) ? axis : best),
    axes[0],
  );
}
