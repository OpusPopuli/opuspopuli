import { Field, ObjectType } from '@nestjs/graphql';
import { PropositionModel } from './proposition.model';

/** One ballot in a county: its date and the measures on it (#1483). */
@ObjectType({
  description: "One of a county's ballots: its election date and its measures.",
})
export class CountyBallotModel {
  @Field(() => Date, { description: 'The election the measures were on.' })
  electionDate!: Date;

  @Field(() => [PropositionModel], {
    description: 'The measures on this ballot, in ballot order.',
  })
  measures!: PropositionModel[];
}

/**
 * A county's measures on its recent ballots (#1483).
 *
 * Public records only. `loaded: false` means the county's measures source
 * hasn't been read, which is a different answer from a county with no
 * measures on its recent ballots: a page shows nothing for the first rather
 * than "no measures".
 */
@ObjectType({
  description: "A county's measures on its recent ballots, most recent first.",
})
export class CountyMeasuresModel {
  @Field(() => String, { description: 'County FIPS code.' })
  fips!: string;

  @Field(() => Boolean, {
    description:
      "Whether the county's measures are in the record. False means its measures source hasn't been read, not that it has no measures.",
  })
  loaded!: boolean;

  @Field(() => [CountyBallotModel], {
    description:
      'Its most recent ballots with measures, newest first. Empty when not loaded.',
  })
  elections!: CountyBallotModel[];
}
