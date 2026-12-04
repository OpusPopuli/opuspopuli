/**
 * County figures (#1485), against a real `postgres_test`.
 *
 * A made-up state "98" with three counties, its file served through a stubbed
 * fetch (the network is the only thing faked). The all-or-nothing write, the
 * history a new vintage keeps and the latest-vintage read with the state's
 * value are the database's, so they're tested on it.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DataType, type DataSourceConfig } from '@opuspopuli/common';
import { DbService } from '@opuspopuli/relationaldb-provider';
import { CountyStatisticsSyncService } from '../../../src/apps/region/src/domains/county-statistics-sync.service';
import { CountyStatisticsQueryService } from '../../../src/apps/region/src/domains/county-statistics-query.service';
import { cleanDatabase, disconnectDatabase, getDbService } from '../utils';

const SCOPE = { stateCode: 'XS', stateFips: '98' };
const URL_ = 'https://stats.example.gov/counties.csv';

function csv(pop: [number, number, number], state: number, income = 70000) {
  return [
    'SUMLEV,STATE,COUNTY,NAME,POP,INCOME,INCOME_MOE',
    `040,98,000,Example State,${state},${income},500`,
    `050,98,001,Alder County,${pop[0]},60000,900`,
    `050,98,003,Birch County,${pop[1]},80000,1200`,
    `050,98,005,Cedar County,${pop[2]},65000,1100`,
  ].join('\n');
}

function source(vintage: string, asOf: string): DataSourceConfig {
  return {
    url: URL_,
    dataType: DataType.COUNTY_STATISTICS,
    contentGoal: 'County figures',
    category: 'Example Population Estimates',
    sourceType: 'bulk_download',
    bulk: {
      format: 'csv',
      csv: {
        fipsColumns: ['STATE', 'COUNTY'],
        rowFilter: { SUMLEV: '050' },
        aggregateFilter: { SUMLEV: '040' },
      },
    },
    statistics: {
      vintage,
      asOf,
      metrics: [
        { metric: 'population', unit: 'people', column: 'POP' },
        {
          metric: 'median_household_income',
          unit: 'usd',
          column: 'INCOME',
          marginColumn: 'INCOME_MOE',
          additive: false,
        },
      ],
    },
  };
}

describe('county statistics (#1485, real DB)', () => {
  let db: DbService;
  let sync: CountyStatisticsSyncService;
  let query: CountyStatisticsQueryService;
  let served: string;

  beforeAll(async () => {
    db = await getDbService();
    sync = new CountyStatisticsSyncService(db);
    query = new CountyStatisticsQueryService(db);
  });

  beforeEach(async () => {
    await cleanDatabase();
    jest
      .spyOn(global, 'fetch')
      .mockImplementation(async () => new Response(served, { status: 200 }));
    await db.jurisdiction.create({
      data: {
        name: 'Example State',
        type: 'STATE',
        level: 'STATE',
        stateCode: 'XS',
        fipsCode: '98',
      },
    });
    for (const [fipsCode, name] of [
      ['98001', 'Alder County'],
      ['98003', 'Birch County'],
      ['98005', 'Cedar County'],
    ]) {
      await db.jurisdiction.create({
        data: {
          name,
          type: 'COUNTY',
          level: 'COUNTY',
          stateCode: 'XS',
          fipsCode,
        },
      });
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await disconnectDatabase();
  });

  it('writes every county and the state, for every metric, with provenance', async () => {
    served = csv([1000, 2000, 3000], 6000);
    const result = await sync.sync(
      [source('2024 estimates', '2024-07-01')],
      SCOPE,
    );

    expect(result).toEqual({ created: 8, updated: 0, skipped: 0 });
    const birch = await db.countyStatistic.findUnique({
      where: {
        fips_metric_vintage: {
          fips: '98003',
          metric: 'median_household_income',
          vintage: '2024 estimates',
        },
      },
    });
    expect(birch).toEqual(
      expect.objectContaining({
        unit: 'usd',
        sourceName: 'Example Population Estimates',
        sourceUrl: URL_,
        asOf: new Date('2024-07-01T00:00:00Z'),
      }),
    );
    expect(Number(birch?.value)).toBe(80000);
    expect(Number(birch?.marginOfError)).toBe(1200);
  });

  it('keeps a vintage when the next arrives, and reads the latest with the state beside it', async () => {
    served = csv([1000, 2000, 3000], 6000);
    await sync.sync([source('2023 estimates', '2023-07-01')], SCOPE);
    served = csv([1100, 2100, 3100], 6300, 72000);
    await sync.sync([source('2024 estimates', '2024-07-01')], SCOPE);

    expect(await db.countyStatistic.count()).toBe(16);
    const figures = await query.forCounty('98001');
    expect(figures).toEqual([
      expect.objectContaining({
        metric: 'median_household_income',
        value: 60000,
        marginOfError: 900,
        vintage: '2024 estimates',
        asOf: '2024-07-01',
        stateValue: 72000,
      }),
      expect.objectContaining({
        metric: 'population',
        value: 1100,
        unit: 'people',
        vintage: '2024 estimates',
        stateValue: 6300,
      }),
    ]);
  });

  it("writes nothing when an additive metric doesn't reconcile with the state", async () => {
    served = csv([1000, 2000, 3000], 6001);
    await expect(
      sync.sync([source('2024 estimates', '2024-07-01')], SCOPE),
    ).rejects.toThrow('does not reconcile');
    expect(await db.countyStatistic.count()).toBe(0);
  });

  it('writes nothing when a county is missing from the file', async () => {
    served = csv([1000, 2000, 3000], 6000)
      .split('\n')
      .filter((line) => !line.includes('Cedar'))
      .join('\n');
    await expect(
      sync.sync([source('2024 estimates', '2024-07-01')], SCOPE),
    ).rejects.toThrow('no row for 1 county');
    expect(await db.countyStatistic.count()).toBe(0);
  });

  it('is empty for a county with no figures', async () => {
    expect(await query.forCounty('98005')).toEqual([]);
  });
});

/**
 * County figures are public; nothing may join them to a person (epic #1105,
 * criterion 9). Held by scanning the source: no file that reads or writes
 * county_statistics also touches signal_profiles.
 */
describe('county statistics never meet personal data (#1485)', () => {
  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return sources(path);
      return /\.ts$/.test(name) && !/\.spec\.ts$/.test(name) ? [path] : [];
    });
  }

  it('no source file touches both county_statistics and signal_profiles', () => {
    const both = sources(join(__dirname, '../../../src')).filter((path) => {
      const text = readFileSync(path, 'utf8');
      return (
        /county_statistics|countyStatistic/.test(text) &&
        /signal_profiles|signalProfile/.test(text)
      );
    });
    expect(both).toEqual([]);
  });
});
