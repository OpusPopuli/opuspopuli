import { Field, Int, ObjectType } from '@nestjs/graphql';
import { RepresentativeModel } from './representative.model';

/**
 * A county's governing board, for any county (#1481): who sits on it, how
 * many seats, and whether its district lines are drawn.
 *
 * Public records only. `loaded: false` means no roster is loaded for this
 * county, which is a different answer from a board with no members: a page
 * shows nothing for the first rather than "0 seats".
 */
@ObjectType({
  description:
    "A county's governing board: its members, its seat count, and whether its district lines are loaded.",
})
export class CountyBoardModel {
  @Field(() => String, { description: 'County FIPS code.' })
  fips!: string;

  @Field(() => Boolean, {
    description:
      "Whether a roster is loaded for this county. False means the county's board isn't in the record yet, not that it has no members.",
  })
  loaded!: boolean;

  @Field(() => Int, {
    description:
      'Seats on the board, counted from the loaded roster. Zero when not loaded.',
  })
  seatCount!: number;

  @Field(() => [RepresentativeModel], {
    description: 'The members, by district.',
  })
  members!: RepresentativeModel[];

  @Field(() => Boolean, {
    description:
      "Whether the county's district lines are drawn, so a reader can be placed in one member's district.",
  })
  districtLinesLoaded!: boolean;
}
