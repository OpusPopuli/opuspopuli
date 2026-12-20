/**
 * countyDataSources / dataSourcesIndex integration tests (#1600).
 *
 * Against a real `postgres_test`: a source's last check and last read come
 * from `pipeline_executions`, matched on the URL before any `#` label, and
 * the state's figures from `county_statistics`. A mocked Prisma would prove
 * the mapping runs, not that the grouping and FILTER clauses are right.
 */

import { DbService } from '@opuspopuli/relationaldb-provider';
import { DataSourcesQueryService } from '../../../src/apps/region/src/domains/data-sources-query.service';
import { DataSourceStatus } from '../../../src/apps/region/src/domains/models/data-sources.model';
import { cleanDatabase, disconnectDatabase, getDbService } from '../utils';

const LEGISTAR = 'https://webapi.legistar.com/v1/napa/events';
const ACS = 'https://api.census.gov/data/2024/acs/acs5';
const VOTES = 'https://elections.example.gov/sov/20-gov.xlsx';
const POPULATION = 'https://census.example.gov/co-est2024-alldata.csv';
const REGISTRATION = 'https://elections.example.gov/ror/county.xlsx';

/** The cache, passed through: each call reads the database. */
const noCache = {
  cachedQuery: <T>(_key: string, fn: () => Promise<T>) => fn(),
};

describe('data sources (#1600, real DB)', () => {
  let db: DbService;
  let query: DataSourcesQueryService;

  beforeAll(async () => {
    db = await getDbService();
    query = new DataSourcesQueryService(db, noCache as never);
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
    dataSources: object[],
    opts: { parent?: string | null; enabled?: boolean } = {},
  ) {
    await db.regionPlugin.create({
      data: {
        name,
        displayName: name,
        version: '1.0.0',
        enabled: opts.enabled ?? true,
        parentRegionId: opts.parent === undefined ? 'california' : opts.parent,
        fipsCode,
        config: { regionId: name, dataSources } as never,
      },
    });
  }

  async function read(
    regionId: string,
    sourceUrl: string,
    dataType: string,
    executedAt: string,
    outcome: 'completed' | 'failed' | 'running',
  ) {
    await db.pipelineExecution.create({
      data: {
        regionId,
        sourceUrl,
        dataType,
        executedAt: new Date(executedAt),
        status: outcome,
        success: outcome !== 'failed',
        errorMessage: outcome === 'failed' ? 'HTTP 403 from upstream' : null,
      },
    });
  }

  it("gives a county's last check and last read, matched past the # label", async () => {
    await plugin('california-napa', '06055', [
      {
        url: LEGISTAR,
        dataType: 'meetings',
        sourceType: 'api',
        contentGoal: 'meetings',
        publisher: {
          name: 'Napa County Board of Supervisors (Legistar)',
          url: 'https://napa.legistar.com/Calendar.aspx',
        },
      },
      {
        url: 'https://www.napacounty.gov/405/Campaign-Statements',
        dataType: 'campaign_finance',
        contentGoal: 'campaign finance',
        unavailable: { reason: 'browser-check', checkedOn: '2026-12-16' },
      },
    ]);
    const now = Date.now();
    const iso = (daysAgo: number) =>
      new Date(now - daysAgo * 86_400_000).toISOString();
    await read(
      'california-napa',
      `${LEGISTAR}#Board`,
      'meetings',
      iso(3),
      'completed',
    );
    await read(
      'california-napa',
      `${LEGISTAR}#Board`,
      'meetings',
      iso(1),
      'failed',
    );
    // A read still in progress is neither a check nor a read yet.
    await read(
      'california-napa',
      `${LEGISTAR}#Board`,
      'meetings',
      iso(0),
      'running',
    );

    const region = await query.forCounty('06055');

    expect(region?.regionId).toBe('california-napa');
    const [meetings, finance, ...missing] = region!.sources;
    expect(meetings).toMatchObject({
      status: DataSourceStatus.READ,
      publisherUrl: 'https://napa.legistar.com/Calendar.aspx',
      lastCheckedAt: new Date(iso(1)),
      lastReadAt: new Date(iso(3)),
    });
    expect(finance).toMatchObject({
      status: DataSourceStatus.UNAVAILABLE,
      reason: 'browser-check',
    });
    expect(missing.map((r) => r.status)).toEqual([
      DataSourceStatus.NOT_CONFIGURED,
      DataSourceStatus.NOT_CONFIGURED,
    ]);
    // The failed read's error text has nowhere to go.
    expect(JSON.stringify(region)).not.toContain('403');
  });

  it('is null for a county that is not enabled', async () => {
    await plugin('california-lake', '06033', [], { enabled: false });

    await expect(query.forCounty('06033')).resolves.toBeNull();
  });

  it('lists the state first with its figures read from county_statistics, then counties by name', async () => {
    await plugin(
      'california',
      '06',
      [
        {
          url: `${ACS}?get=NAME,B19013_001E`,
          dataType: 'county_statistics',
          sourceType: 'api',
          contentGoal: 'figures',
          syncCadence: '0 4 15 12 *',
        },
        ...[VOTES, POPULATION, REGISTRATION].map((url) => ({
          url,
          dataType: 'county_thresholds',
          sourceType: 'bulk_download',
          contentGoal: 'thresholds',
          syncCadence: '0 4 15 * *',
        })),
      ],
      { parent: null },
    );
    await plugin('california-sonoma', '06097', []);
    await plugin('california-napa', '06055', []);
    await plugin('federal', '00', [], { parent: null, enabled: false });
    await db.jurisdiction.create({
      data: {
        name: 'Napa County',
        type: 'COUNTY',
        level: 'COUNTY',
        stateCode: 'CA',
        fipsCode: '06055',
      },
    });
    const retrievedAt = new Date(Date.now() - 40 * 86_400_000);
    await db.countyStatistic.create({
      data: {
        fips: '06055',
        metric: 'median_household_income',
        vintage: 'ACS 2020-2024',
        asOf: new Date('2024-12-31'),
        value: 100000,
        unit: 'usd',
        sourceId: 'acs5',
        sourceName: 'U.S. Census Bureau, ACS 5-year',
        sourceUrl: ACS,
        retrievedAt,
      },
    });

    await db.countyThreshold.create({
      data: {
        fips: '06055',
        gubernatorialVotes: 50000,
        gubernatorialYear: 2026,
        registeredVoters: 80000,
        population: 137000,
        populationSource: POPULATION,
        sourceUrl: VOTES,
        retrievedAt,
      },
    });

    const index = await query.index();

    expect(index.map((r) => r.regionId)).toEqual([
      'california',
      'california-napa',
      'california-sonoma',
    ]);
    expect(index[0].sources[0]).toMatchObject({
      dataType: 'county_statistics',
      // Yearly: read 40 days ago is recent for it.
      status: DataSourceStatus.READ,
      lastReadAt: retrievedAt,
    });
    // The registration report's URL isn't recorded, but it was read in the
    // same run: every thresholds source carries that run's read.
    const thresholds = index[0].sources.filter(
      (s) => s.dataType === 'county_thresholds',
    );
    expect(thresholds.map((s) => s.lastReadAt)).toEqual([
      retrievedAt,
      retrievedAt,
      retrievedAt,
    ]);
  });
});
