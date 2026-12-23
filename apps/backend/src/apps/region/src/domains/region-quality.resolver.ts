import { UseGuards } from '@nestjs/common';
import { Args, Extensions, Query, Resolver } from '@nestjs/graphql';
import { AuthGuard } from 'src/common/guards/auth.guard';
import { Roles } from 'src/common/decorators/roles.decorator';
import { Role } from 'src/common/enums/role.enum';
import { RegionQualityScorecardModel } from './models/region-quality.model';
import { QualityScorecardService } from './quality/quality-scorecard.service';

/** Longer than any region plugin name; a longer argument names none. */
const MAX_REGION_ID_LENGTH = 100;

/**
 * The region quality scorecard (#1617, D6): an operator's view, run from
 * Postman like the syncs. Each county's PR shows its scorecard, and the
 * rollout gate is `passesGate`.
 */
@Resolver()
export class RegionQualityResolver {
  constructor(private readonly scorecards: QualityScorecardService) {}

  @Query(() => [RegionQualityScorecardModel], {
    description:
      "A region's data against the quality bar, or every enabled region's when regionId is omitted. Admin only.",
  })
  @UseGuards(AuthGuard)
  @Roles(Role.Admin)
  @Extensions({ complexity: 100 })
  async regionQualityScorecard(
    @Args('regionId', { type: () => String, nullable: true })
    regionId?: string | null,
  ): Promise<RegionQualityScorecardModel[]> {
    // An explicit null, as the guide's all-regions call sends, means omitted.
    if (regionId != null && regionId.length > MAX_REGION_ID_LENGTH) {
      return [];
    }
    return (await this.scorecards.scorecards(
      regionId ?? undefined,
    )) as unknown as RegionQualityScorecardModel[];
  }
}
