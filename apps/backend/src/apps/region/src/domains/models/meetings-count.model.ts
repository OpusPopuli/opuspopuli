import { Field, Int, ObjectType } from '@nestjs/graphql';

/**
 * How many meetings a county has held since a date (#1482, #1490), with
 * where the record comes from and when it was last read, so the figure can
 * carry its source like every other (§3).
 *
 * Public records only.
 */
@ObjectType({
  description:
    'How many meetings a county has held since a date, with the source of its meeting record.',
})
export class MeetingsCountModel {
  @Field(() => String, { description: 'County FIPS code.' })
  fips!: string;

  @Field(() => Date, { description: 'Counted from this date.' })
  since!: Date;

  @Field(() => Int, {
    description:
      'Meetings held between `since` and now. Meetings still to come are not counted.',
  })
  count!: number;

  @Field(() => String, {
    nullable: true,
    description:
      "Where the county's meeting record is read from: its region's one meetings source. Null when the region declares more than one, or none.",
  })
  sourceUrl!: string | null;

  @Field(() => Date, {
    description: "When the county's meeting record was last written.",
  })
  retrievedAt!: Date;
}
