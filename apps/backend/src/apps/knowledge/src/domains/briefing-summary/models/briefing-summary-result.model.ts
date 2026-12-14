import { Field, ObjectType } from '@nestjs/graphql';
import { RelevanceExplanationProvenanceModel } from '../../personalized-feed/models/relevance-explanation-provenance.model';

/**
 * The briefing's opening paragraph and its receipt (#1452). The paragraph is
 * model-written, so it carries the same "How this was made" receipt as the
 * "Why this" explanations below it (#1586), with the same type: the prompt,
 * the model and its build, and when. Never the counts or name it was given.
 */
@ObjectType('BriefingSummaryResult')
export class BriefingSummaryResultModel {
  @Field()
  text!: string;

  @Field(() => RelevanceExplanationProvenanceModel)
  provenance!: RelevanceExplanationProvenanceModel;
}
