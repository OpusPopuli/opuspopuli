import { Field, Float, ObjectType, registerEnumType } from '@nestjs/graphql';

/**
 * A region's data against the quality bar (#1617). Admin-only: findings
 * carry record ids, never names, emails or addresses (D5).
 */

export enum QualityStatusGQL {
  PASS = 'PASS',
  WARN = 'WARN',
  FAIL = 'FAIL',
}

registerEnumType(QualityStatusGQL, {
  name: 'QualityStatus',
  description:
    'PASS: meets the bar. WARN: below it, never blocks the rollout. FAIL: below it, blocks the rollout unless a declared gap or unavailable source explains it.',
});

@ObjectType({ description: 'What one quality check found.' })
export class QualityFindingModel {
  @Field(() => String, {
    description: 'The check, e.g. representatives.members.',
  })
  checkId!: string;

  @Field(() => QualityStatusGQL)
  status!: QualityStatusGQL;

  @Field(() => Float, {
    nullable: true,
    description: 'What was measured: a count, a share or a number of days.',
  })
  measured?: number | null;

  @Field(() => Float, {
    nullable: true,
    description: 'What it was held to.',
  })
  threshold?: number | null;

  @Field(() => [String], {
    description: 'Up to ten ids of the records behind a WARN or FAIL.',
  })
  sampleIds!: string[];

  @Field(() => String, {
    nullable: true,
    description:
      'The declaration that explains a WARN or FAIL: <dataType>:<gap field> or <dataType>:unavailable.',
  })
  explainedBy?: string | null;
}

@ObjectType({ description: "One area of a region's data and its checks." })
export class QualityAreaModel {
  @Field(() => String, {
    description:
      'representatives, bios, meetings, propositions, boundaries or campaign_finance.',
  })
  area!: string;

  @Field(() => QualityStatusGQL, {
    description: "The area's worst finding.",
  })
  status!: QualityStatusGQL;

  @Field(() => Boolean, {
    description: 'Whether a FAIL in this area has no explanation.',
  })
  unexplainedFail!: boolean;

  @Field(() => [QualityFindingModel])
  findings!: QualityFindingModel[];
}

@ObjectType({
  description: "A region's data against the quality bar, area by area.",
})
export class RegionQualityScorecardModel {
  @Field(() => String)
  regionId!: string;

  @Field(() => String)
  regionName!: string;

  @Field(() => Boolean, { description: 'Held to the county bar.' })
  isCounty!: boolean;

  @Field(() => Date)
  checkedAt!: Date;

  @Field(() => Boolean, {
    description:
      'The rollout gate: true when no FAIL is left unexplained. A WARN never blocks.',
  })
  passesGate!: boolean;

  @Field(() => [QualityAreaModel])
  areas!: QualityAreaModel[];

  @Field(() => String, {
    nullable: true,
    description:
      'Set when the region could not be scored. It then has no areas and does not pass the gate.',
  })
  error?: string | null;
}
