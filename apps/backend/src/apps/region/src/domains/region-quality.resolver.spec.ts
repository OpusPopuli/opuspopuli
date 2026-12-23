import { ROLES_KEY } from 'src/common/decorators/roles.decorator';
import { IS_PUBLIC_KEY } from 'src/common/decorators/public.decorator';
import { Role } from 'src/common/enums/role.enum';
import { RegionQualityResolver } from './region-quality.resolver';
import type { QualityScorecardService } from './quality/quality-scorecard.service';

describe('RegionQualityResolver', () => {
  const card = { regionId: 'california-napa', passesGate: true, areas: [] };

  function resolver() {
    const scorecards = { scorecards: jest.fn().mockResolvedValue([card]) };
    return {
      scorecards,
      resolver: new RegionQualityResolver(
        scorecards as unknown as QualityScorecardService,
      ),
    };
  }

  it('is for admins only, never public', () => {
    const handler = RegionQualityResolver.prototype.regionQualityScorecard;

    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([Role.Admin]);
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBeUndefined();
  });

  it('answers the named region’s scorecard', async () => {
    const { resolver: r, scorecards } = resolver();

    expect(await r.regionQualityScorecard('california-napa')).toEqual([card]);
    expect(scorecards.scorecards).toHaveBeenCalledWith('california-napa');
  });

  it('answers every enabled region’s when none is named', async () => {
    const { resolver: r, scorecards } = resolver();

    await r.regionQualityScorecard();

    expect(scorecards.scorecards).toHaveBeenCalledWith(undefined);
  });

  it('answers every enabled region’s when the id is sent as null', async () => {
    const { resolver: r, scorecards } = resolver();

    expect(await r.regionQualityScorecard(null)).toEqual([card]);
    expect(scorecards.scorecards).toHaveBeenCalledWith(undefined);
  });

  it('answers none for an id longer than any region’s, without a query', async () => {
    const { resolver: r, scorecards } = resolver();

    expect(await r.regionQualityScorecard('x'.repeat(101))).toEqual([]);
    expect(scorecards.scorecards).not.toHaveBeenCalled();
  });
});
