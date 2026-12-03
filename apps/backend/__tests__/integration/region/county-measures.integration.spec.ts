/**
 * Measures by county (#1483), against a real `postgres_test`.
 *
 * The answer joins `region_plugins` (which region covers a county) to
 * `propositions.region_plugin_name`, and asks `pipeline_executions` whether
 * the county's measures source has been run, so it's tested on the database
 * rather than a mocked Prisma. Runs are recorded through the pipeline's own
 * tracker, the path every scrape takes, so the signal read here is the one
 * the pipeline writes. Shaped like the one county with measures loaded
 * today: two ballots, lettered measures past Z.
 */

import { DbService } from '@opuspopuli/relationaldb-provider';
import { ExecutionTrackerService } from '@opuspopuli/scraping-pipeline';
import { RegionQueryService } from '../../../src/apps/region/src/domains/region-query.service';
import { RegionCacheService } from '../../../src/apps/region/src/domains/region-cache.service';
import { PrismaExecutionTrackerRepository } from '../../../src/apps/region/src/infrastructure/prisma-execution-tracker-repository';
import { cleanDatabase, disconnectDatabase, getDbService } from '../utils';

/** The cache must never be reached: a cached answer loses its Dates. */
function failingCache() {
  const fail = () => {
    throw new Error('countyMeasures must not use the region cache');
  };
  return { get: fail, set: fail, has: fail, delete: fail, keys: fail } as never;
}

const NOVEMBER = new Date('2026-11-03T00:00:00Z');
const JUNE = new Date('2026-06-02T00:00:00Z');
const MARCH = new Date('2024-03-05T00:00:00Z');

describe('measures by county (#1483, real DB)', () => {
  let db: DbService;
  let query: RegionQueryService;
  let tracker: ExecutionTrackerService;

  beforeAll(async () => {
    db = await getDbService();
    query = new RegionQueryService(db, new RegionCacheService(failingCache()));
    tracker = new ExecutionTrackerService(
      new PrismaExecutionTrackerRepository(db),
    );
  });

  beforeEach(async () => {
    await cleanDatabase();
  });

  afterAll(async () => {
    await disconnectDatabase();
  });

  async function plugin(
    name: string,
    fipsCode: string,
    { enabled = true, regionId = name } = {},
  ) {
    await db.regionPlugin.create({
      data: {
        name,
        displayName: name,
        version: '1',
        fipsCode,
        enabled,
        config: { regionId },
      },
    });
  }

  /** A run of a region's source, recorded as the pipeline records one. */
  async function run(regionId: string, dataType: string, success = true) {
    const session = await ExecutionTrackerService.beginSession(
      tracker,
      undefined,
      {
        regionId,
        sourceUrl: `https://registrar.example.gov/${regionId}/${dataType}`,
        dataType,
      },
    );
    await session.finalize(success, {
      itemsExtracted: 0,
      itemsFailed: success ? 0 : 1,
      extractionTimeMs: 1,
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

  const notLoaded = (fips: string) => ({ fips, loaded: false, elections: [] });

  describe('a county whose measures are in the record', () => {
    beforeEach(async () => {
      await plugin('test-sonoma', '06097');
      await run('test-sonoma', 'propositions');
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

    it('answers in Dates, which the DateTime scalar requires', async () => {
      const result = await query.getCountyMeasures('06097', 2);
      for (const ballot of result.elections) {
        expect(ballot.electionDate).toBeInstanceOf(Date);
        for (const m of ballot.measures) {
          expect(m.electionDate).toBeInstanceOf(Date);
          expect(m.createdAt).toBeInstanceOf(Date);
        }
      }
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

    it('counts one election written at two times of day as one ballot', async () => {
      await measure('test-sonoma', 'f', new Date('2026-11-03T07:00:00Z'));
      const result = await query.getCountyMeasures('06097', 2);
      expect(result.elections.map((b) => b.electionDate)).toEqual([
        NOVEMBER,
        JUNE,
      ]);
      expect(titles(result.elections[0])).toContain('Measure F');
    });

    it("carries only the county's own measures: not the state's, another county's, a deleted or an undated one", async () => {
      await plugin('test-state', '06');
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
  });

  describe('loaded', () => {
    it('is true with no ballots when its measures source ran and found none', async () => {
      await plugin('test-alpine', '06003');
      await run('test-alpine', 'propositions');
      expect(await query.getCountyMeasures('06003', 2)).toEqual({
        fips: '06003',
        loaded: true,
        elections: [],
      });
    });

    it('is true for measures on file from before runs were recorded', async () => {
      await plugin('test-sonoma', '06097');
      await measure('test-sonoma', 'a', JUNE);
      const result = await query.getCountyMeasures('06097', 2);
      expect(result.loaded).toBe(true);
      expect(titles(result.elections[0])).toEqual(['Measure A']);
    });

    it("finds the run under the config's regionId when it differs from the plugin's name", async () => {
      await plugin('test-napa', '06055', { regionId: 'us-ca-napa' });
      await run('us-ca-napa', 'propositions');
      expect((await query.getCountyMeasures('06055', 2)).loaded).toBe(true);
    });

    it('is false for a county no region covers', async () => {
      expect(await query.getCountyMeasures('06003', 2)).toEqual(
        notLoaded('06003'),
      );
    });

    it('is false for a switched-off region, whatever it holds', async () => {
      await plugin('test-yolo', '06113', { enabled: false });
      await run('test-yolo', 'propositions');
      await measure('test-yolo', 'a', NOVEMBER);
      expect(await query.getCountyMeasures('06113', 2)).toEqual(
        notLoaded('06113'),
      );
    });

    it('is false when its measures source has only failed, or only other sources have run', async () => {
      await plugin('test-alameda', '06001');
      await run('test-alameda', 'propositions', false);
      await run('test-alameda', 'meetings');
      expect(await query.getCountyMeasures('06001', 2)).toEqual(
        notLoaded('06001'),
      );
    });
  });
});
