import { Field, ObjectType } from '@nestjs/graphql';

/**
 * How a model-written text in the knowledge subgraph was made (#1586): the
 * receipt's model and prompt rows. Written for the "Why this" explanations
 * the nightly rerank makes, and served on the briefing paragraph and on RAG
 * answers (#1649) too.
 *
 * Its own type rather than the region subgraph's `AiProvenanceModel`: that
 * type is not `@shareable`, and an explanation has no source document to
 * name — it is made from our own summary of the item and the reader's
 * profile, which the page states in words. Every field is nullable: a row
 * written before a field was recorded reads "Not recorded" on the receipt.
 */
@ObjectType('RelevanceExplanationProvenance')
export class RelevanceExplanationProvenanceModel {
  /** sha256 of the prompt template that produced the explanation */
  @Field({ nullable: true })
  promptHash?: string;

  /** The prompt template's version, e.g. "v3" */
  @Field({ nullable: true })
  promptVersion?: string;

  /** Model name as served, e.g. "qwen3.5:9b" */
  @Field({ nullable: true })
  llmModel?: string;

  /** Exact model build (digest) */
  @Field({ nullable: true })
  llmDigest?: string;

  /** When the explanation was generated */
  @Field({ nullable: true })
  generatedAt?: Date;
}
