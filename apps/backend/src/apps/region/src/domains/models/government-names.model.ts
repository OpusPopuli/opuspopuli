import { Field, ObjectType } from '@nestjs/graphql';
import { JurisdictionTypeGQL } from './jurisdiction.model';

/**
 * What a region calls its government, in the reader's language (#1557):
 * its legislature's chambers and their members, and its county boards and
 * theirs, as its config declares them. The platform's copy names them from
 * here, and says something generic for a region that declares none, so no
 * state's names live in it.
 */

/** Words in each language the platform is read in. English always. */
@ObjectType('LocalizedText')
export class LocalizedTextModel {
  @Field(() => String)
  en!: string;

  @Field(() => String, {
    nullable: true,
    description:
      'Spanish, where the region gives it; read the English otherwise.',
  })
  es?: string | null;
}

@ObjectType('ChamberNames', {
  description: "One chamber of the state's legislature, in the region's words.",
})
export class ChamberNamesModel {
  @Field(() => JurisdictionTypeGQL, {
    description: 'The district type the chamber is elected from.',
  })
  districtType!: JurisdictionTypeGQL;

  @Field(() => LocalizedTextModel, {
    description: "The chamber, e.g. 'Assembly'.",
  })
  chamber!: LocalizedTextModel;

  @Field(() => LocalizedTextModel, {
    description: "One member, as a sentence names them after 'Each' or 'your'.",
  })
  member!: LocalizedTextModel;
}

@ObjectType('CountyBoardNames', {
  description: "The region's county boards and their members, in its words.",
})
export class CountyBoardNamesModel {
  @Field(() => LocalizedTextModel, {
    description: "The board, e.g. 'Board of Supervisors'.",
  })
  name!: LocalizedTextModel;

  @Field(() => LocalizedTextModel, {
    description: "One member, as a sentence names them after 'Each' or 'your'.",
  })
  member!: LocalizedTextModel;
}

@ObjectType('GovernmentNames', {
  description:
    "What the region calls its legislature's chambers and its county boards. Empty where its config names none.",
})
export class GovernmentNamesModel {
  @Field(() => [ChamberNamesModel])
  chambers!: ChamberNamesModel[];

  @Field(() => CountyBoardNamesModel, { nullable: true })
  countyBoard?: CountyBoardNamesModel | null;
}
