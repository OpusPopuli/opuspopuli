import { Field, Int, ObjectType } from '@nestjs/graphql';
import { JurisdictionTypeGQL } from './jurisdiction.model';

/**
 * One chamber of a state's legislature, as its district map is drawn
 * (#1553): how many districts it has, from the boundary source the map
 * draws them from, so a share of the state's people per member can be
 * worked out and cited (§3).
 *
 * Public records only.
 */
@ObjectType({
  description:
    "One chamber of a state's legislature: how many districts its map draws, and where the map comes from.",
})
export class LegislativeChamberModel {
  @Field(() => JurisdictionTypeGQL, {
    description:
      'The district type: STATE_ASSEMBLY_DISTRICT for the lower chamber, STATE_SENATE_DISTRICT for the upper.',
  })
  type!: JurisdictionTypeGQL;

  @Field(() => Int, { description: 'Districts drawn on the map.' })
  districts!: number;

  @Field(() => String, { description: 'The boundary source, by its name.' })
  sourceName!: string;

  @Field(() => String, { description: 'Where the boundaries are read from.' })
  sourceUrl!: string;

  @Field(() => Date, { description: 'When the boundaries were last read.' })
  retrievedAt!: Date;
}

/**
 * The legislature of the state a county is in (#1553): its chambers, each
 * only when its whole map comes from one source. Empty when the state's
 * districts aren't drawn.
 */
@ObjectType({
  description:
    'The legislature of the state a county is in: its chambers, each with its count of districts and their source.',
})
export class StateLegislatureModel {
  @Field(() => String, { description: 'County FIPS code.' })
  fips!: string;

  @Field(() => [LegislativeChamberModel], {
    description:
      "The state's chambers with a drawn map. A chamber whose districts come from more than one source is left out: its count couldn't be cited to one.",
  })
  chambers!: LegislativeChamberModel[];
}
