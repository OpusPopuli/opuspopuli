/**
 * countyBoard(fips) integration tests (#1481).
 *
 * Against a real `postgres_test`: the answer joins `region_plugins` (which
 * plugin covers the county), `representatives` (its roster) and the shape
 * tables (whether district lines are drawn in the county's own frame). A
 * mocked Prisma would prove the mapping runs, not that these join right.
 */

import { DbService } from '@opuspopuli/relationaldb-provider';
import type { ICache } from '@opuspopuli/common';
import { RegionQueryService } from '../../../src/apps/region/src/domains/region-query.service';
import { RegionCacheService } from '../../../src/apps/region/src/domains/region-cache.service';
import { countyFrameKey } from '../../../src/apps/region/src/domains/shapes/shapes-builder.service';
import { cleanDatabase, disconnectDatabase, getDbService } from '../utils';

function memoryCache(): ICache<string> {
  const store = new Map<string, string>();
  return {
    get: (k: string) => store.get(k),
    set: (k: string, v: string) => {
      store.set(k, v);
    },
    has: (k: string) => store.has(k),
    delete: (k: string) => store.delete(k),
    keys: () => [...store.keys()],
    clear: () => {
      store.clear();
    },
    get size() {
      return store.size;
    },
    destroy: () => {
      store.clear();
    },
  } as unknown as ICache<string>;
}

const SOURCE = {
  sourceName: 'county.example',
  sourceUrl: 'https://county.example/districts',
  retrievedAt: new Date('2026-11-27T00:00:00Z'),
};

describe('countyBoard (#1481, real DB)', () => {
  let db: DbService;
  let cache: RegionCacheService;
  let query: RegionQueryService;

  beforeAll(async () => {
    db = await getDbService();
  });

  beforeEach(async () => {
    await cleanDatabase();
    // A fresh cache per test: the board is cached by county code, and
    // several tests use the same county.
    cache = new RegionCacheService(memoryCache());
    query = new RegionQueryService(db, cache);
  });

  afterAll(async () => {
    await disconnectDatabase();
  });

  async function county(fips: string, name: string) {
    return db.jurisdiction.create({
      data: {
        name,
        type: 'COUNTY',
        level: 'COUNTY',
        stateCode: 'CA',
        fipsCode: fips,
      },
    });
  }

  async function plugin(name: string, fips: string, enabled = true) {
    await db.regionPlugin.create({
      data: { name, displayName: name, version: '1', fipsCode: fips, enabled },
    });
  }

  async function roster(regionId: string, seats: number) {
    await db.representative.createMany({
      data: Array.from({ length: seats }, (_, i) => ({
        externalId: `${regionId}-sup-${i + 1}`,
        regionId,
        name: `Member ${i + 1}`,
        chamber: 'Board of Supervisors',
        district: String(i + 1),
      })),
    });
  }

  /** Draw `count` supervisorial districts in the county's own frame. */
  async function districtLines(countyId: string, fips: string, count: number) {
    const frameKey = countyFrameKey(countyId);
    await db.shapeFrame.create({
      data: {
        frameKey,
        jurisdictionId: countyId,
        viewBox: [0, 0, 100, 100],
        insetViewBox: [],
        projectionSrid: 3310,
      },
    });
    for (let i = 1; i <= count; i++) {
      const district = await db.jurisdiction.create({
        data: {
          name: `District ${i}`,
          type: 'COUNTY_SUPERVISOR_DISTRICT',
          level: 'COUNTY',
          stateCode: 'CA',
          fipsCode: `test-${fips}-${i}`,
        },
      });
      await db.jurisdictionShape.create({
        data: {
          frameKey,
          jurisdictionId: district.id,
          path: 'M0 0h9v9Z',
          ...SOURCE,
        },
      });
    }
  }

  it("returns a county's roster, seat count and district lines", async () => {
    const sonoma = await county('06097', 'Sonoma County');
    await plugin('test-sonoma', '06097');
    await roster('test-sonoma', 5);
    await districtLines(sonoma.id, '06097', 5);

    const board = await query.getCountyBoard('06097');

    expect(board.loaded).toBe(true);
    expect(board.seatCount).toBe(5);
    expect(board.members.map((m) => m.district)).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
    ]);
    expect(board.districtLinesLoaded).toBe(true);
  });

  it('reports eleven seats where the board has eleven', async () => {
    await county('06075', 'San Francisco County');
    await plugin('test-sf', '06075');
    await roster('test-sf', 11);

    const board = await query.getCountyBoard('06075');

    expect(board.seatCount).toBe(11);
    expect(board.members).toHaveLength(11);
  });

  it('says a county with no roster is not loaded, rather than empty', async () => {
    await county('06003', 'Alpine County');

    const board = await query.getCountyBoard('06003');

    expect(board).toEqual({
      fips: '06003',
      loaded: false,
      seatCount: 0,
      members: [],
      districtLinesLoaded: false,
    });
  });

  it('treats a switched-off plugin as no roster', async () => {
    await county('06097', 'Sonoma County');
    await plugin('test-sonoma', '06097', false);
    await roster('test-sonoma', 5);

    const board = await query.getCountyBoard('06097');

    expect(board.loaded).toBe(false);
    expect(board.members).toEqual([]);
  });

  it("never reports another county's roster or lines", async () => {
    const sonoma = await county('06097', 'Sonoma County');
    await county('06041', 'Marin County');
    await plugin('test-sonoma', '06097');
    await roster('test-sonoma', 5);
    await districtLines(sonoma.id, '06097', 5);

    const marin = await query.getCountyBoard('06041');

    expect(marin.loaded).toBe(false);
    expect(marin.districtLinesLoaded).toBe(false);
  });

  it('has no district lines when only the county outline is drawn', async () => {
    const sonoma = await county('06097', 'Sonoma County');
    await plugin('test-sonoma', '06097');
    await roster('test-sonoma', 5);
    await districtLines(sonoma.id, '06097', 0);

    const board = await query.getCountyBoard('06097');

    expect(board.loaded).toBe(true);
    expect(board.districtLinesLoaded).toBe(false);
  });

  it("serves a repeat read from cache, and a roster sync's invalidation clears it", async () => {
    await county('06097', 'Sonoma County');
    await plugin('test-sonoma', '06097');
    await roster('test-sonoma', 5);
    expect((await query.getCountyBoard('06097')).seatCount).toBe(5);

    await db.representative.deleteMany({ where: { regionId: 'test-sonoma' } });
    // Still the cached board until the sync's invalidation runs.
    expect((await query.getCountyBoard('06097')).seatCount).toBe(5);

    // What representatives-sync does after writing a roster.
    await cache.invalidateCache('representatives:');
    expect((await query.getCountyBoard('06097')).loaded).toBe(false);
  });
});
