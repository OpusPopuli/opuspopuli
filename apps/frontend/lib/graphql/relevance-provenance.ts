import type { AiProvenance } from "./region";

/**
 * How a briefing "Why this" explanation was made (#1586), as the knowledge
 * subgraph's `RelevanceExplanationProvenance` returns it. Every field may be
 * absent: explanations written before it was recorded read "Not recorded"
 * on the receipt.
 */
export interface RelevanceExplanationProvenance {
  promptHash?: string | null;
  promptVersion?: string | null;
  llmModel?: string | null;
  llmDigest?: string | null;
  generatedAt?: string | null;
}

/** Selection set for a `RelevanceExplanationProvenance` field. */
export const RELEVANCE_PROVENANCE_FIELDS = `
  promptHash
  promptVersion
  llmModel
  llmDigest
  generatedAt
`;

/** What a "Why this" panel needs to show its explanation's receipt. */
export interface ExplanationReceipt {
  readonly provenance: AiProvenance;
  /** What the explanation was made from, already translated. */
  readonly madeFrom: string;
}

/**
 * The receipt for an explanation, or null where none was returned. An
 * explanation is always model-written, so the kind is fixed here on purpose:
 * none of the four briefing queries selects a `kind`. It never
 * names a source document, so `madeFrom` says in words what the prompt read.
 */
export function explanationReceipt(
  provenance: RelevanceExplanationProvenance | null | undefined,
  madeFrom: string,
): ExplanationReceipt | null {
  if (!provenance) return null;
  return { provenance: { ...provenance, kind: "AI" }, madeFrom };
}
