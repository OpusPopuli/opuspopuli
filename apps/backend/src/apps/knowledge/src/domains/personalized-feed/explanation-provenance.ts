import type { ILLMProvider } from '@opuspopuli/llm-provider';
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
    relevanceExplanationProvenance: provenanceOf(row),
  };
}

/** The provenance columns every explanation cache shares (#1586, #1452). */
export type ProvenanceColumns = Omit<ExplanationRow, 'relevanceExplanation'>;

/**
 * The receipt for a cached, model-written text, read from its row. An
 * unrecorded column is left absent for the receipt to say "Not recorded";
 * nothing is filled in.
 */
export function provenanceOf(
  row: ProvenanceColumns,
): RelevanceExplanationProvenanceModel {
  return {
    promptHash: row.templateHash ?? undefined,
    promptVersion: row.promptVersion ?? undefined,
    llmModel: row.llmModel ?? undefined,
    llmDigest: row.llmDigest ?? undefined,
    generatedAt: row.computedAt,
  };
}

/**
 * The exact build of the model that is serving, or null when it cannot be
 * resolved. Recorded as unknown, never guessed, and never a reason to fail
 * the generation it describes.
 */
export async function modelDigestOf(llm: ILLMProvider): Promise<string | null> {
  try {
    return (await llm.getModelDigest()) ?? null;
  } catch {
    return null;
  }
}
