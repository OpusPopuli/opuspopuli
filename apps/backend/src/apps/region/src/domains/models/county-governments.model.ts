import { Field, ObjectType } from '@nestjs/graphql';
import { JurisdictionModel } from './jurisdiction.model';

/**
 * The local governments that share a county (#1484): its cities and its
 * school districts, both from the Census's lists of governments.
 *
 * Special districts aren't here. The fire and water layers the region loads
 * map service areas, not governments (a city's fire department, a private
 * water company), so counting them would claim governments that aren't.
 * They come with an authoritative list of special districts.
 *
 * Public records only.
 */
@ObjectType({
  description:
    'The local governments that share a county: its cities and school districts. Special districts are not included.',
})
export class CountyGovernmentsModel {
  @Field(() => String, { description: 'County FIPS code.' })
  fips!: string;

  @Field(() => Boolean, {
    description:
      "Whether the county's boundary is on file, so its governments can be placed. False means the county is not in the record, not that it has none.",
  })
  loaded!: boolean;

  @Field(() => [JurisdictionModel], {
    description:
      'Its incorporated cities and towns, by name. A city counts where at least 1% of its area is in the county.',
  })
  cities!: JurisdictionModel[];

  @Field(() => [JurisdictionModel], {
    description:
      'Its school districts (unified, elementary and high), by name. A district serving more than one county is listed in each where at least 1% of its area lies.',
  })
  schoolDistricts!: JurisdictionModel[];
}
