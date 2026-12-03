/**
 * Measures by county (#1483), against a real `postgres_test`.
 *
 * The answer joins `region_plugins` (which region covers a county) to
 * `propositions.region_plugin_name`, and asks `source_versions` whether the
 * county's measures source has been read, so it's tested on the database
 * rather than a mocked Prisma. Shaped like the one county with measures
 * loaded today: two ballots, lettered measures past Z.
 */

import type { ICache } from '@opuspopuli/common';
import { DbService } from '@opuspopuli/relationaldb-provider';
import { RegionQueryService } from '../../../src/apps/region/src/domains/region-query.service';
import { RegionCacheService } from '../../../src/apps/region/src/domains/region-cache.service';
import { cleanDatabase, disconnectDatabase, getDbService } from '../utils';

/** A working in-memory cache, so the listing's caching is real too. */
function memoryCache(): ICache<string> {
  const store = new Map<string, string>();
  return {
    get: async (key: string) => store.get(key),
    set: async (key: string, value: string) => void store.set(key, value),
    has: async (key: string) => store.has(key),
    delete: async (key: string) => store.delete(key),
    keys: async () => [...store.keys()],
    clear: async () => store.clear(),
    size: 0,
    destroy: async () => store.clear(),
  } as unknown as ICache<string>;
}

const NOVEMBER = new Date('2026-11-03T00:00:00Z');
const JUNE = new Date('2026-06-02T00:00:00Z');
const MARCH = new Date('2024-03-05T00:00:00Z');

describe('measures by county (#1483, real DB)', () => {
  let db: DbService;
  let cache: RegionCacheService;
  let query: RegionQueryService;

  beforeAll(async () => {
    db = await getDbService();
  });

  beforeEach(async () => {
    await cleanDatabase();
    cache = new RegionCacheService(memoryCache());
    query = new RegionQueryService(db, cache);
  });

  afterAll(async () => {
    await disconnectDatabase();
  });

  async function plugin(name: string, fipsCode: string, enabled = true) {
    await db.regionPlugin.create({
      data: { name, displayName: name, version: '1', fipsCode, enabled },
    });
  }

  let reads = 0;
  /** A fetch of the region's source for `dataType`, as the pipeline files it. */
  async function sourceRead(regionId: string, dataType: string) {
    reads += 1;
    await db.sourceVersion.create({
      data: {
        contentHash: `hash-${regionId}-${dataType}-${reads}`.padEnd(64, '0'),
        content: Buffer.from('<html></html>'),
        byteSize: 13,
        sourceUrl: `https://registrar.example.gov/${regionId}/${dataType}`,
        fetchedAt: new Date('2026-10-12T00:00:00Z'),
        regionId,
        dataType,
      },
    });
  }

  async function measure(
    regionPluginName: string,
    letter: string,
    electionDate: Date | null,
    deletedAt: Date | null = null,
  ) {
    const date = electionDate?.toISOString().slice(0, 10) ?? 'undated';
    await db.proposition.create({
      data: {
        externalId: `${regionPluginName}-${date}-measure-${letter}`,
        title: `Measure ${letter.toUpperCase()}`,
        summary: `Measure ${letter.toUpperCase()}`,
        regionPluginName,
        electionDate,
        deletedAt,
      },
    });
  }

  const titles = (ballot: { measures: { title: string }[] }) =>
    ballot.measures.map((m) => m.title);

  describe('a county whose measures are in the record', () => {
    beforeEach(async () => {
      await plugin('test-sonoma', '06097');
      await sourceRead('test-sonoma', 'propositions');
      for (const letter of ['d', 'ab', 'aa', 'e']) {
        await measure('test-sonoma', letter, NOVEMBER);
      }
      for (const letter of ['b', 'a', 'c']) {
        await measure('test-sonoma', letter, JUNE);
      }
      await measure('test-sonoma', 'z', MARCH);
    });

    it('lists the two most recent ballots, newest first, each in ballot order', async () => {
      const result = await query.getCountyMeasures('06097', 2);

      expect(result.fips).toBe('06097');
      expect(result.loaded).toBe(true);
      expect(result.elections.map((b) => b.electionDate)).toEqual([
        NOVEMBER,
        JUNE,
      ]);
      // A…Z before AA, as a ballot letters them.
      expect(titles(result.elections[0])).toEqual([
        'Measure D',
        'Measure E',
        'Measure AA',
        'Measure AB',
      ]);
      expect(titles(result.elections[1])).toEqual([
        'Measure A',
        'Measure B',
        'Measure C',
      ]);
    });

    it('takes as many ballots as asked', async () => {
      const one = await query.getCountyMeasures('06097', 1);
      expect(one.elections.map((b) => b.electionDate)).toEqual([NOVEMBER]);

      const three = await query.getCountyMeasures('06097', 3);
      expect(three.elections.map((b) => b.electionDate)).toEqual([
        NOVEMBER,
        JUNE,
        MARCH,
      ]);
    });

    it("carries only the county's own measures: not the state's, another county's, a deleted or an undated one", async () => {
      await plugin('test-state', '06');
      await sourceRead('test-state', 'propositions');
      await measure('test-state', '1', NOVEMBER);
      await plugin('test-marin', '06041');
      await measure('test-marin', 'f', NOVEMBER);
      await measure('test-sonoma', 'x', NOVEMBER, new Date());
      await measure('test-sonoma', 'y', null);

      const result = await query.getCountyMeasures('06097', 4);
      const all = result.elections.flatMap(titles);
      expect(all).toHaveLength(8);
      for (const stray of [
        'Measure 1',
        'Measure F',
        'Measure X',
        'Measure Y',
      ]) {
        expect(all).not.toContain(stray);
      }
    });

    it('serves a sync from the cache until the propositions sync clears it', async () => {
      await query.getCountyMeasures('06097', 2);
      await measure('test-sonoma', 'f', NOVEMBER);

      const cached = await query.getCountyMeasures('06097', 2);
      expect(titles(cached.elections[0])).not.toContain('Measure F');

      // The prefix PropositionsSyncService clears after writing.
      await cache.invalidateCache('propositions:');
      const fresh = await query.getCountyMeasures('06097', 2);
      expect(titles(fresh.elections[0])).toContain('Measure F');
    });
  });

  describe('a county whose measures are not in the record', () => {
    const notLoaded = (fips: string) => ({
      fips,
      loaded: false,
      elections: [],
    });

    it('says so for a county no region covers', async () => {
      expect(await query.getCountyMeasures('06003', 2)).toEqual(
        notLoaded('06003'),
      );
    });

    it('says so for a switched-off region, whatever it holds', async () => {
      await plugin('test-yolo', '06113', false);
      await sourceRead('test-yolo', 'propositions');
      await measure('test-yolo', 'a', NOVEMBER);
      expect(await query.getCountyMeasures('06113', 2)).toEqual(
        notLoaded('06113'),
      );
    });

    it('says so when its measures source has never been read, even with other sources read', async () => {
      await plugin('test-alameda', '06001');
      await sourceRead('test-alameda', 'meetings');
      expect(await query.getCountyMeasures('06001', 2)).toEqual(
        notLoaded('06001'),
      );
    });
  });

  it('is loaded with no ballots when the source was read and had no measures', async () => {
    await plugin('test-alpine', '06003');
    await sourceRead('test-alpine', 'propositions');
    expect(await query.getCountyMeasures('06003', 2)).toEqual({
      fips: '06003',
      loaded: true,
      elections: [],
    });
  });
});
