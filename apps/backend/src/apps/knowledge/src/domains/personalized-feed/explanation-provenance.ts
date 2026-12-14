import type { RelevanceExplanationProvenanceModel } from './models/relevance-explanation-provenance.model';

/**
 * The relevance-cache columns a reader of explanations selects (#1586): the
 * explanation and what made it. The same names on all four caches.
 *
 * Committees are read in the region subgraph, which cannot import this, so
 * `legislative-committee-relevance.field.resolver.ts` keeps a twin of this
 * select and mapping. A column added here must be added there too.
 */
export const EXPLANATION_SELECT = {
  relevanceExplanation: true,
  templateHash: true,
  promptVersion: true,
  llmModel: true,
  llmDigest: true,
  computedAt: true,
} as const;

/** A relevance-cache row as {@link EXPLANATION_SELECT} reads it. */
export interface ExplanationRow {
  relevanceExplanation: string | null;
  templateHash: string | null;
  promptVersion: string | null;
  llmModel: string | null;
  llmDigest: string | null;
  computedAt: Date;
}

/** What a result carries for its explanation. */
export interface ExplanationFields {
  relevanceExplanation?: string;
  relevanceExplanationProvenance?: RelevanceExplanationProvenanceModel;
}

/**
 * The explanation and its receipt, or neither. A row with no explanation
 * (a skip, a rejection, a failed run) gets no receipt: there is no text for
 * it to describe.
 */
export function explanationFields(
  row: ExplanationRow | undefined,
): ExplanationFields {
  const text = row?.relevanceExplanation;
  if (!row || !text) return {};
  return {
    relevanceExplanation: text,
    relevanceExplanationProvenance: {
      promptHash: row.templateHash ?? undefined,
      promptVersion: row.promptVersion ?? undefined,
      llmModel: row.llmModel ?? undefined,
      llmDigest: row.llmDigest ?? undefined,
      generatedAt: row.computedAt,
    },
  };
}
