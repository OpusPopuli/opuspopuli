import { ObjectType, Field } from '@nestjs/graphql';
import { RelevanceExplanationProvenanceModel } from '../personalized-feed/models/relevance-explanation-provenance.model';

@ObjectType()
export class QueryResult {
  @Field()
  answer!: string;

  @Field(() => [String])
  sourcedFrom!: string[];

  /**
   * The answer's receipt (#1649): the prompt and model that wrote it. Absent
   * when no model wrote the answer (nothing relevant was found).
   */
  @Field(() => RelevanceExplanationProvenanceModel, {
    nullable: true,
    description:
      'The prompt and model that wrote the answer. Null when no model wrote it.',
  })
  provenance?: RelevanceExplanationProvenanceModel;
}
