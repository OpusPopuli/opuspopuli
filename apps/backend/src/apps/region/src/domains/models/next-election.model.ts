import { Field, ObjectType } from '@nestjs/graphql';
import { PropositionModel } from './proposition.model';

/**
 * The next election a county's voters face (#1497), from its state's
 * election calendar: statewide, or the county's own special election if
 * sooner.
 *
 * Calendar days are `YYYY-MM-DD` strings, not timestamps: an election day is
 * a day in the state's own time, and an instant at midnight UTC reads as the
 * day before anywhere west of Greenwich.
 *
 * Public records only.
 */
@ObjectType({
  description:
    "The next election a county's voters face, with the deadlines its source states.",
})
export class NextElectionModel {
  @Field(() => String, { description: 'County FIPS code.' })
  fips!: string;

  @Field(() => String, { description: 'Election day, YYYY-MM-DD.' })
  date!: string;

  @Field(() => String, {
    description: "Its kind, e.g. 'primary', 'general' or 'special'.",
  })
  kind!: string;

  @Field(() => String, { description: 'Its name, as the source gives it.' })
  name!: string;

  @Field(() => Boolean, {
    description: "Whether it's the county's own special election.",
  })
  countySpecial!: boolean;

  @Field(() => String, {
    nullable: true,
    description:
      'The last day to register to vote in it, YYYY-MM-DD, as the source states it. Null when the source states none.',
  })
  registrationDeadline?: string | null;

  @Field(() => String, {
    nullable: true,
    description:
      'The last day to request a vote-by-mail ballot, YYYY-MM-DD, as the source states it. Null when the source states none.',
  })
  vbmRequestDeadline?: string | null;

  @Field(() => String, { description: 'Where the dates were read.' })
  sourceUrl!: string;

  @Field(() => Date, { description: 'When the dates were read.' })
  retrievedAt!: Date;

  @Field(() => Boolean, {
    description:
      "Whether the county's measures are in the record (as on countyMeasures). False means not loaded, not that the ballot has none.",
  })
  measuresLoaded!: boolean;

  @Field(() => [PropositionModel], {
    description:
      "The county's measures on this ballot, in ballot order. Empty when not loaded.",
  })
  measures!: PropositionModel[];
}
