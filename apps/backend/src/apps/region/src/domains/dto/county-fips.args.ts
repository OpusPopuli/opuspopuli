import { ArgsType, Field, Int } from '@nestjs/graphql';
import { IsDate, IsInt, Matches, Max, Min } from 'class-validator';

/**
 * A county named by its FIPS code: two state digits, three county digits.
 * Anything else is refused before it reaches a query.
 */
@ArgsType()
export class CountyFipsArgs {
  @Field(() => String, { description: 'County FIPS code, e.g. "06097".' })
  @Matches(/^\d{5}$/, { message: 'fips must be a five-digit county FIPS code' })
  fips!: string;
}

/** A county's next meetings (#1482): how many, at most. */
@ArgsType()
export class UpcomingMeetingsArgs extends CountyFipsArgs {
  @Field(() => Int, {
    defaultValue: 3,
    description: 'How many upcoming meetings, 1 to 20.',
  })
  @IsInt()
  @Min(1)
  @Max(20)
  take!: number;
}

/** A county's meetings since a date (#1482). */
@ArgsType()
export class MeetingsCountArgs extends CountyFipsArgs {
  @Field(() => Date, {
    description: 'Count meetings scheduled on or after this.',
  })
  @IsDate()
  since!: Date;
}

/** A county's measures (#1483): on how many of its most recent ballots. */
@ArgsType()
export class CountyMeasuresArgs extends CountyFipsArgs {
  @Field(() => Int, {
    defaultValue: 2,
    description: 'How many of the most recent ballots with measures, 1 to 4.',
  })
  @IsInt()
  @Min(1)
  @Max(4)
  elections!: number;
}

/** A figure named by its metric key (#1576), e.g. turnout_registered. */
@ArgsType()
export class CountyStatisticMetricArgs {
  @Field(() => String, {
    description: 'A metric key, e.g. "turnout_registered".',
  })
  @Matches(/^[a-z][a-z0-9_]{0,99}$/, {
    message: 'metric must be a lowercase metric key',
  })
  metric!: string;
}
