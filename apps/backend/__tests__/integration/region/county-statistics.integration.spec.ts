/**
 * County figures (#1485), against a real `postgres_test`.
 *
 * A made-up state "98" with three counties, its file served through a stubbed
 * fetch (the network is the only thing faked). The all-or-nothing write, the
 * history a new vintage keeps and the latest-vintage read with the state's
 * value are the database's, so they're tested on it.
 */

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

  it('updates a vintage in place when it is synced again', async () => {
    served = csv([1000, 2000, 3000], 6000);
    await sync.sync([source('2024 estimates', '2024-07-01')], SCOPE);
    served = csv([1000, 2500, 3000], 6500);
    const result = await sync.sync(
      [source('2024 estimates', '2024-07-01')],
      SCOPE,
    );

    expect(result).toEqual({ created: 0, updated: 8, skipped: 0 });
    expect(await db.countyStatistic.count()).toBe(8);
    const [population] = (await query.forCounty('98003')).filter(
      (f) => f.metric === 'population',
    );
    expect(population).toEqual(
      expect.objectContaining({ value: 2500, stateValue: 6500 }),
    );
  });

  it('writes nothing when a later source fails', async () => {
    served = csv([1000, 2000, 3000], 6000);
    const second: DataSourceConfig = {
      ...source('2024 estimates', '2024-07-01'),
      url: 'https://stats.example.gov/households.csv',
      statistics: {
        vintage: '2024 estimates',
        asOf: '2024-07-01',
        metrics: [{ metric: 'households', unit: 'count', column: 'HH' }],
      },
    };
    await expect(
      sync.sync([source('2024 estimates', '2024-07-01'), second], SCOPE),
    ).rejects.toThrow('has no column "HH"');
    expect(await db.countyStatistic.count()).toBe(0);
  });

  it('rolls back the rows already written when the database refuses one', async () => {
    served = csv([1000, 2000, 3000], 6000);
    const refused = source('2024 estimates', '2024-07-01');
    // Passes every check in code, then exceeds the column (VARCHAR(100)), so
    // the failure is inside the transaction, after earlier rows are written.
    refused.statistics!.metrics[1].metric = 'm'.repeat(101);
    await expect(sync.sync([refused], SCOPE)).rejects.toThrow();
    expect(await db.countyStatistic.count()).toBe(0);
  });

  it('reads a figure with no state row as having no state value', async () => {
    served = csv([1000, 2000, 3000], 6000)
      .split('\n')
      .filter((line) => !line.startsWith('040'))
      .join('\n');
    const medianOnly = source('2024 estimates', '2024-07-01');
    medianOnly.statistics!.metrics = medianOnly.statistics!.metrics.filter(
      (m) => m.additive === false,
    );
    await sync.sync([medianOnly], SCOPE);

    expect(await query.forCounty('98001')).toEqual([
      expect.objectContaining({
        metric: 'median_household_income',
        value: 60000,
        stateValue: null,
      }),
    ]);
  });

  it('reads a Census-shaped API answer: a JSON grid, the state by a second call, a no-value code (#1486)', async () => {
    const api: DataSourceConfig = {
      url: 'https://api.example.gov/data/acs?get=NAME,RENT,RENT_M&for=county:*&in=state:98',
      dataType: DataType.COUNTY_STATISTICS,
      contentGoal: 'County figures',
      category: 'Example Community Survey',
      sourceType: 'api',
      api: { apiKeyEnvVar: 'EXAMPLE_CENSUS_KEY', apiKeyHeader: 'key' },
      bulk: {
        format: 'json',
        csv: {
          fipsColumns: ['state', 'county'],
          stateRowUrl:
            'https://api.example.gov/data/acs?get=NAME,RENT,RENT_M&for=state:98',
          nullTokens: ['-666666666', '-222222222'],
        },
      },
      statistics: {
        vintage: '2020–2024 ACS 5-year',
        asOf: '2024-12-31',
        metrics: [
          {
            metric: 'median_gross_rent',
            unit: 'usd',
            column: 'RENT',
            marginColumn: 'RENT_M',
            additive: false,
          },
        ],
      },
    };
    const counties = JSON.stringify([
      ['NAME', 'RENT', 'RENT_M', 'state', 'county'],
      ['Alder County', '1500', '40', '98', '001'],
      ['Birch County', '-666666666', '-222222222', '98', '003'],
      ['Cedar County', '1700', '55', '98', '005'],
    ]);
    const state = JSON.stringify([
      ['NAME', 'RENT', 'RENT_M', 'state'],
      ['Example State', '1600', '10', '98'],
    ]);
    process.env.EXAMPLE_CENSUS_KEY = 'k'.repeat(40);
    jest.restoreAllMocks();
    jest.spyOn(global, 'fetch').mockImplementation(
      async (u) =>
        new Response(String(u).includes('for=state') ? state : counties, {
          status: 200,
        }),
    );
    try {
      const result = await sync.sync([api], SCOPE);
      expect(result).toEqual({ created: 3, updated: 0, skipped: 1 });
      expect(await query.forCounty('98001')).toEqual([
        expect.objectContaining({
          metric: 'median_gross_rent',
          value: 1500,
          marginOfError: 40,
          stateValue: 1600,
        }),
      ]);
      // The Census published no estimate for Birch: no row, not a zero.
      expect(await query.forCounty('98003')).toEqual([]);
    } finally {
      delete process.env.EXAMPLE_CENSUS_KEY;
    }
  });

  it('is empty for a county with no figures', async () => {
    expect(await query.forCounty('98005')).toEqual([]);
  });

  describe('one figure for every county, for the map (#1576)', () => {
    it('reads every county at the latest vintage, with the state beside it', async () => {
      served = csv([1000, 2000, 3000], 6000);
      await sync.sync([source('2023 estimates', '2023-07-01')], SCOPE);
      served = csv([1100, 2100, 3100], 6300);
      await sync.sync([source('2024 estimates', '2024-07-01')], SCOPE);

      expect(await query.layer('population')).toEqual({
        metric: 'population',
        unit: 'people',
        vintage: '2024 estimates',
        asOf: '2024-07-01',
        stateValue: 6300,
        sourceName: 'Example Population Estimates',
        sourceUrl: URL_,
        retrievedAt: expect.any(Date),
        counties: [
          { fips: '98001', value: 1100, marginOfError: null },
          { fips: '98003', value: 2100, marginOfError: null },
          { fips: '98005', value: 3100, marginOfError: null },
        ],
      });
      // A margin rides along where the source gives one.
      expect(
        (await query.layer('median_household_income'))?.counties[1],
      ).toEqual({ fips: '98003', value: 80000, marginOfError: 1200 });
    });

    it('never colours a county from another year: one missing from the latest vintage is left out', async () => {
      served = csv([1000, 2000, 3000], 6000);
      await sync.sync([source('2023 estimates', '2023-07-01')], SCOPE);
      const [row] = await db.countyStatistic.findMany({
        where: { fips: '98001', metric: 'population' },
      });
      await db.countyStatistic.create({
        data: {
          ...row,
          vintage: '2024 estimates',
          asOf: new Date('2024-07-01'),
          value: 1100,
        },
      });

      const layer = await query.layer('population');
      expect(layer?.vintage).toBe('2024 estimates');
      expect(layer?.counties).toEqual([
        { fips: '98001', value: 1100, marginOfError: null },
      ]);
      expect(layer?.stateValue).toBeNull();
    });

    it("never cites one source for another's rows sharing its vintage label", async () => {
      served = csv([1000, 2000, 3000], 6000);
      await sync.sync([source('2024 estimates', '2024-07-01')], SCOPE);
      const [row] = await db.countyStatistic.findMany({
        where: { fips: '98003', metric: 'population' },
      });
      await db.countyStatistic.update({
        where: {
          fips_metric_vintage: {
            fips: '98003',
            metric: 'population',
            vintage: '2024 estimates',
          },
        },
        data: { sourceId: `${row.sourceId}-other`, sourceName: 'Another' },
      });

      // One source's rows, under that source's name, never the other's.
      const layer = await query.layer('population');
      expect(layer?.sourceName).toBe('Example Population Estimates');
      expect(layer?.counties.map((c) => c.fips)).toEqual(['98001', '98005']);
    });

    it('is null for a figure no county has', async () => {
      expect(await query.layer('turnout_registered')).toBeNull();
    });
  });
});
