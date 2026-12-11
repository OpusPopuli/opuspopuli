/**
 * A region's names for its government, read from its config in the
 * database (#1557).
 *
 * Against a real `postgres_test`, with California's config as the package
 * ships it: the names the copy shows are the ones its config declares.
 */

import { DbService } from '@opuspopuli/relationaldb-provider';
import { RegionQueryService } from '../../../src/apps/region/src/domains/region-query.service';
import { RegionCacheService } from '../../../src/apps/region/src/domains/region-cache.service';
import {
  cleanDatabase,
  disconnectDatabase,
  getDbService,
  loadStateRegion,
} from '../utils';

describe('Government names (#1557, real DB)', () => {
  let db: DbService;
  let query: RegionQueryService;

  beforeAll(async () => {
    db = await getDbService();
    query = new RegionQueryService(
      db,
      new RegionCacheService({
        get: () => undefined,
        set: () => undefined,
        has: () => false,
        delete: () => false,
        keys: () => [],
        clear: () => undefined,
        size: 0,
        destroy: () => undefined,
      } as never),
    );
  });

  beforeEach(async () => {
    await cleanDatabase();
    await loadStateRegion(db, '06');
  });

  afterAll(async () => {
    await disconnectDatabase();
  });

  it("names California's chambers and boards as its config does", async () => {
    const names = await query.getGovernmentNames('california');

    expect(names.chambers).toEqual([
      {
        districtType: 'STATE_ASSEMBLY_DISTRICT',
        chamber: { en: 'Assembly', es: 'Asamblea' },
        member: {
          en: 'state Assembly member',
          es: 'miembro de la Asamblea estatal',
        },
      },
      {
        districtType: 'STATE_SENATE_DISTRICT',
        chamber: { en: 'Senate', es: 'Senado' },
        member: { en: 'state senator', es: 'senador estatal' },
      },
    ]);
    expect(names.countyBoard?.member.en).toBe('supervisor');
  });

  it('names nothing for a region with no record', async () => {
    await expect(query.getGovernmentNames('nowhere')).resolves.toEqual({
      chambers: [],
      countyBoard: null,
    });
  });
});
