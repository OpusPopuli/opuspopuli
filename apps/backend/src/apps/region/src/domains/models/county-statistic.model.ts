import { Field, Float, ObjectType } from '@nestjs/graphql';

/**
 * One county figure, its latest vintage, with where it came from and the
 * state's own value beside it (#1485). Comparisons are with the state, never
 * a ranking of counties.
 *
 * Public aggregate records only.
 */
@ObjectType({
  description:
    "One of a county's figures: its latest vintage, its source, and the state's value of the same figure.",
})
export class CountyStatisticModel {
  @Field(() => String, {
    description: 'A stable key, e.g. median_household_income.',
  })
  metric!: string;

  @Field(() => Float)
  value!: number;

  @Field(() => Float, {
    nullable: true,
    description: 'The margin of error, where the source states one (ACS).',
  })
  marginOfError?: number | null;

  @Field(() => String, { description: 'usd, percent, people, years or count.' })
  unit!: string;

  @Field(() => String, {
    description: 'What the figure describes, as its source labels it.',
  })
  vintage!: string;

  @Field(() => String, {
    description: 'When that vintage ends or was published, YYYY-MM-DD.',
  })
  asOf!: string;

  @Field(() => Float, {
    nullable: true,
    description:
      "The state's value of the same figure and vintage. Null when the source gave none.",
  })
  stateValue?: number | null;

  @Field(() => String)
  sourceName!: string;

  @Field(() => String)
  sourceUrl!: string;

  @Field(() => Date)
  retrievedAt!: Date;
}

/** One county's value of a figure on the map (#1576). */
@ObjectType({ description: "One county's value of a figure." })
export class CountyStatisticValueModel {
  @Field(() => String, {
    description:
      "County FIPS code: the state's two digits, then the county's three.",
  })
  fips!: string;

  @Field(() => Float)
  value!: number;

  @Field(() => Float, {
    nullable: true,
    description: 'The margin of error, where the source states one (ACS).',
  })
  marginOfError?: number | null;
}

/**
 * One figure for every county that has it, at a single vintage (#1576): what
 * a statewide map shades. One vintage, so counties from different years are
 * never coloured side by side.
 *
 * Public aggregate records only.
 */
@ObjectType({
  description:
    "One figure for every county that has it, at the latest vintage any county has, with its source and the state's value.",
})
export class CountyStatisticLayerModel {
  @Field(() => String, {
    description: 'A stable key, e.g. turnout_registered.',
  })
  metric!: string;

  @Field(() => String, { description: 'usd, percent, people, years or count.' })
  unit!: string;

  @Field(() => String, {
    description: 'What the figure describes, as its source labels it.',
  })
  vintage!: string;

  @Field(() => String, {
    description: 'When that vintage ends or was published, YYYY-MM-DD.',
  })
  asOf!: string;

  @Field(() => Float, {
    nullable: true,
    description:
      "The state's value of the same figure and vintage. Null when the source gave none.",
  })
  stateValue?: number | null;

  @Field(() => String)
  sourceName!: string;

  @Field(() => String)
  sourceUrl!: string;

  @Field(() => Date, { description: 'When the latest county row was read.' })
  retrievedAt!: Date;

  @Field(() => [CountyStatisticValueModel], {
    description: 'Each county with the figure, by FIPS code.',
  })
  counties!: CountyStatisticValueModel[];
}
