/**
 * Reading county figures (#1485), from synthetic files: a made-up state "98"
 * with three counties, laid out as a state's statistical agencies lay out
 * theirs.
 */
import {
  DataType,
  type DataSourceConfig,
  type StatisticMetricConfig,
} from '@opuspopuli/common';
import type { DbService } from '@opuspopuli/relationaldb-provider';
import {
  assertComplete,
  assertReconciles,
  CountyStatisticsSyncService,
  readDelimitedFigures,
  readSheetFigures,
} from './county-statistics-sync.service';

const GRID = [
  ['County', 'Population', 'Median age'],
  ['Alder', '1,000', '40'],
  ['Birch', '2000', '35'],
  // The same county again, as a share: read, it would be a second Birch.
  ['Birch (percent)', '33', ''],
  ['Cedar', '3000', '30'],
  ['State Total', '6000', '33'],
];
let mockGrid: string[][] = GRID;
let mockPdfGrid: string[][] = [];
const mockPdfOptions: unknown[] = [];
jest.mock('@opuspopuli/scraping-pipeline', () => ({
  parseXlsxGrid: () => mockGrid,
  parsePdfGrid: async (_body: unknown, options: unknown) => {
    mockPdfOptions.push(options);
    return mockPdfGrid;
  },
}));

/** What a sync wrote, one "fips metric value" line per upsert. */
const writtenRows = (queryRaw: jest.Mock): string[] =>
  queryRaw.mock.calls.map((call) => {
    const [fips, metric, , , value] = call.slice(1);
    return `${fips} ${metric} ${value}`;
  });

const COUNTIES = new Set(['98001', '98003', '98005']);
const STATE = '98';

const CSV = [
  'SUMLEV,STATE,COUNTY,NAME,POP,INCOME,INCOME_MOE',
  '040,98,000,Example State,6000,70000,500',
  '050,98,001,Alder County,1000,60000,900',
  '050,98,003,"Birch County, East",2000,80000,1200',
  '050,98,005,Cedar County,3000,65000,1100',
].join('\n');

const csvSource: DataSourceConfig = {
  url: 'https://stats.example.gov/counties.csv',
  dataType: DataType.COUNTY_STATISTICS,
  contentGoal: 'County figures',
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
    vintage: '2024 estimates',
    asOf: '2024-07-01',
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

describe('readDelimitedFigures', () => {
  it('reads each county and the state row, with margins, by FIPS', () => {
    const figures = readDelimitedFigures(
      csvSource,
      CSV,
      csvSource.statistics!.metrics,
      STATE,
    );
    expect([...figures.keys()].sort()).toEqual([
      '98',
      '98001',
      '98003',
      '98005',
    ]);
    expect(figures.get('98003')?.get('median_household_income')).toEqual({
      value: 80000,
      margin: 1200,
    });
    expect(figures.get('98')?.get('population')).toEqual({
      value: 6000,
      margin: null,
    });
  });

  it('refuses a renamed column rather than yield empty figures', () => {
    expect(() =>
      readDelimitedFigures(
        csvSource,
        CSV.replace('POP', 'POPULATION'),
        csvSource.statistics!.metrics,
        STATE,
      ),
    ).toThrow('has no column "POP"');
  });

  it('refuses a cell that is not a number', () => {
    expect(() =>
      readDelimitedFigures(
        csvSource,
        CSV.replace('3000,65000', '(X),65000'),
        csvSource.statistics!.metrics,
        STATE,
      ),
    ).toThrow('"(X)" is not a number');
  });

  it('refuses hex and exponents, which Number() would accept', () => {
    for (const cell of ['0x10', '1e3']) {
      expect(() =>
        readDelimitedFigures(
          csvSource,
          CSV.replace('3000,65000', `${cell},65000`),
          csvSource.statistics!.metrics,
          STATE,
        ),
      ).toThrow(`"${cell}" is not a number`);
    }
  });

  it('refuses a county read twice, rather than keep the last', () => {
    expect(() =>
      readDelimitedFigures(
        csvSource,
        `${CSV}\n050,98,005,Cedar County,3100,65000,1100`,
        csvSource.statistics!.metrics,
        STATE,
      ),
    ).toThrow('more than one row for 98005');
  });

  it("skips another state's total, which matches the same filter", () => {
    const figures = readDelimitedFigures(
      csvSource,
      `${CSV}\n040,97,000,Elsewhere,9999,1,1`,
      csvSource.statistics!.metrics,
      STATE,
    );
    expect(figures.has('97000')).toBe(false);
    expect(figures.get(STATE)?.get('population')?.value).toBe(6000);
  });

  it('reads every non-state row when there is no rowFilter', () => {
    const unfiltered: DataSourceConfig = {
      ...csvSource,
      bulk: {
        format: 'csv',
        csv: {
          fipsColumns: ['STATE', 'COUNTY'],
          aggregateFilter: { SUMLEV: '040' },
        },
      },
    };
    const figures = readDelimitedFigures(
      unfiltered,
      CSV,
      csvSource.statistics!.metrics,
      STATE,
    );
    expect([...figures.keys()].sort()).toEqual([
      '98',
      '98001',
      '98003',
      '98005',
    ]);
  });
});

describe('readSheetFigures', () => {
  const sheetSource: DataSourceConfig = {
    ...csvSource,
    bulk: {
      format: 'xlsx',
      xlsx: {
        labelColumn: 0,
        skipRowPattern: '\\(percent\\)$',
        excludeLabels: ['State Total'],
      },
    },
  };
  const fipsByName = new Map([
    ['alder', '98001'],
    ['birch', '98003'],
    ['cedar', '98005'],
  ]);

  beforeEach(() => {
    mockGrid = GRID;
  });

  it('matches counties by name and reads each metric from its column', () => {
    const figures = readSheetFigures(
      sheetSource,
      Buffer.from(''),
      [
        { metric: 'population', unit: 'people', valueColumn: 1 },
        {
          metric: 'median_age',
          unit: 'years',
          valueColumn: 2,
          additive: false,
        },
      ],
      fipsByName,
      { stateCode: 'XS', stateFips: STATE },
    );
    expect(figures.get('98001')?.get('population')?.value).toBe(1000);
    expect(figures.get('98')?.get('median_age')?.value).toBe(33);
    expect(figures.size).toBe(4);
  });

  const population: StatisticMetricConfig[] = [
    { metric: 'population', unit: 'people', valueColumn: 1 },
  ];
  // "Birch (percent)" normalizes to a name that maps to Birch here.
  const sharesMapToBirch = new Map([
    ...fipsByName,
    ['birch (percent)', '98003'],
  ]);

  it('skips the rows skipRowPattern names', () => {
    const figures = readSheetFigures(
      sheetSource,
      Buffer.from(''),
      population,
      sharesMapToBirch,
      { stateCode: 'XS', stateFips: STATE },
    );
    expect(figures.get('98003')?.get('population')?.value).toBe(2000);
  });

  it('refuses a county read twice when nothing skips the second', () => {
    const noSkip: DataSourceConfig = {
      ...sheetSource,
      bulk: { format: 'xlsx', xlsx: { excludeLabels: ['State Total'] } },
    };
    expect(() =>
      readSheetFigures(noSkip, Buffer.from(''), population, sharesMapToBirch, {
        stateCode: 'XS',
        stateFips: STATE,
      }),
    ).toThrow('more than one row for 98003');
  });

  it('has no state row when no label names it', () => {
    const noState: DataSourceConfig = {
      ...sheetSource,
      bulk: { format: 'xlsx', xlsx: { skipRowPattern: '\\(percent\\)$' } },
    };
    const figures = readSheetFigures(
      noState,
      Buffer.from(''),
      population,
      fipsByName,
      { stateCode: 'XS', stateFips: STATE },
    );
    expect(figures.has(STATE)).toBe(false);
    expect(figures.size).toBe(3);
  });
});

describe('assertComplete', () => {
  const figures = () =>
    readDelimitedFigures(csvSource, CSV, csvSource.statistics!.metrics, STATE);
  const required = { stateRowRequired: true };

  it('passes every county and the state', () => {
    expect(() =>
      assertComplete('u', figures(), COUNTIES, STATE, required),
    ).not.toThrow();
  });

  it('refuses a missing county, a missing state row, or a stranger', () => {
    expect(() =>
      assertComplete(
        'u',
        figures(),
        new Set([...COUNTIES, '98007']),
        STATE,
        required,
      ),
    ).toThrow('no row for 1 county (98007)');
    const noState = figures();
    noState.delete(STATE);
    expect(() =>
      assertComplete('u', noState, COUNTIES, STATE, required),
    ).toThrow('no state row');
    expect(() =>
      assertComplete(
        'u',
        figures(),
        new Set(['98001', '98003']),
        STATE,
        required,
      ),
    ).toThrow(/aren't this state's counties.*\(98005\)/);
  });

  it('passes without a state row when nothing needs reconciling', () => {
    const noState = figures();
    noState.delete(STATE);
    expect(() =>
      assertComplete('u', noState, COUNTIES, STATE, {
        stateRowRequired: false,
      }),
    ).not.toThrow();
  });
});

describe('assertReconciles', () => {
  const figures = () =>
    readDelimitedFigures(csvSource, CSV, csvSource.statistics!.metrics, STATE);

  it("passes an additive metric whose counties sum to the state's row", () => {
    expect(() =>
      assertReconciles('u', 'population', figures(), STATE),
    ).not.toThrow();
  });

  it('names the counties an additive metric has no figure for', () => {
    const f = figures();
    f.get('98003')!.delete('population');
    expect(() => assertReconciles('u', 'population', f, STATE)).toThrow(
      'publishes no figure for 98003',
    );
  });

  it('refuses one that does not', () => {
    expect(() =>
      assertReconciles('u', 'median_household_income', figures(), STATE),
    ).toThrow('counties sum to 205000');
  });
});

describe('CountyStatisticsSyncService.sync', () => {
  const scope = { stateCode: 'XS', stateFips: STATE };
  const named: DataSourceConfig = { ...csvSource, category: 'Example Stats' };
  let db: {
    jurisdiction: { findMany: jest.Mock; findFirst: jest.Mock };
    $transaction: jest.Mock;
  };
  let queryRaw: jest.Mock;
  const service = () =>
    new CountyStatisticsSyncService(db as unknown as DbService);

  beforeEach(() => {
    queryRaw = jest.fn().mockResolvedValue([{ inserted: true }]);
    db = {
      jurisdiction: {
        findMany: jest.fn().mockResolvedValue([
          { name: 'Alder County', fipsCode: '98001' },
          { name: 'Birch County', fipsCode: '98003' },
          { name: 'Cedar County', fipsCode: '98005' },
        ]),
        findFirst: jest.fn().mockResolvedValue({ id: 'state' }),
      },
      $transaction: jest.fn((fn: (tx: unknown) => Promise<void>) =>
        fn({ $queryRaw: queryRaw }),
      ),
    };
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      text: async () => CSV,
    } as Response);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('writes a row per place and metric, counting new and updated', async () => {
    queryRaw.mockResolvedValueOnce([{ inserted: false }]);
    const result = await service().sync([named], scope);
    // 4 places x 2 metrics.
    expect(queryRaw).toHaveBeenCalledTimes(8);
    expect(result).toEqual({ created: 7, updated: 1, skipped: 0 });
  });

  it('refuses to file a state row with no STATE jurisdiction', async () => {
    db.jurisdiction.findFirst.mockResolvedValue(null);
    await expect(service().sync([named], scope)).rejects.toThrow(
      'no STATE jurisdiction with code 98',
    );
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('needs no STATE jurisdiction when no state row is written', async () => {
    db.jurisdiction.findFirst.mockResolvedValue(null);
    const countiesOnly: DataSourceConfig = {
      ...named,
      bulk: {
        format: 'csv',
        csv: { fipsColumns: ['STATE', 'COUNTY'], rowFilter: { SUMLEV: '050' } },
      },
      statistics: {
        ...named.statistics!,
        metrics: named.statistics!.metrics.filter((m) => m.additive === false),
      },
    };
    const result = await service().sync([countiesOnly], scope);
    expect(result.created).toBe(3);
    expect(db.jurisdiction.findFirst).not.toHaveBeenCalled();
  });

  it('refuses a day that does not exist, before fetching', async () => {
    const feb30: DataSourceConfig = {
      ...named,
      statistics: { ...named.statistics!, asOf: '2024-02-30' },
    };
    await expect(service().sync([feb30], scope)).rejects.toThrow(
      'asOf "2024-02-30" is not a real YYYY-MM-DD day',
    );
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('refuses when no counties are loaded', async () => {
    db.jurisdiction.findMany.mockResolvedValue([]);
    await expect(service().sync([named], scope)).rejects.toThrow(
      'no counties loaded for XS',
    );
  });

  it('refuses a metric two sources both supply', async () => {
    await expect(
      service().sync(
        [named, { ...named, url: 'https://b.example.gov/x' }],
        scope,
      ),
    ).rejects.toThrow(
      'population (2024 estimates) comes from more than one source',
    );
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('refuses a source naming one metric twice', async () => {
    const twice: DataSourceConfig = {
      ...named,
      statistics: {
        ...named.statistics!,
        metrics: [
          { metric: 'population', unit: 'people', column: 'POP' },
          { metric: 'population', unit: 'people', column: 'POP' },
        ],
      },
    };
    await expect(service().sync([twice], scope)).rejects.toThrow(
      'names population more than once',
    );
  });

  it('refuses a source declaring both csv and xlsx', async () => {
    const both: DataSourceConfig = {
      ...named,
      bulk: { ...named.bulk!, xlsx: {} },
    };
    await expect(service().sync([both], scope)).rejects.toThrow(
      'declares both bulk.csv and bulk.xlsx',
    );
  });

  it('refuses a source with no readable name, before fetching', async () => {
    await expect(service().sync([csvSource], scope)).rejects.toThrow(
      'has no category',
    );
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('binds asOf as the day itself, so no time zone moves it', async () => {
    await service().sync([named], scope);
    const values = queryRaw.mock.calls[0].slice(1);
    expect(values).toContain('2024-07-01');
  });

  it('writes nothing when a later source fails', async () => {
    const second: DataSourceConfig = {
      ...named,
      url: 'https://b.example.gov/x',
      statistics: {
        vintage: '2024 estimates',
        asOf: '2024-07-01',
        metrics: [{ metric: 'households', unit: 'count', column: 'HH' }],
      },
    };
    await expect(service().sync([named, second], scope)).rejects.toThrow(
      'has no column "HH"',
    );
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('fails on a non-success fetch', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status: 404,
      statusText: 'Not Found',
    } as Response);
    await expect(service().sync([named], scope)).rejects.toThrow('HTTP 404');
  });
});

/**
 * The Census Data API's shape (#1486): a JSON grid, header first, counties in
 * one call and the state in another, with the ACS's no-value codes. Synthetic
 * state "98".
 */
describe('a Census-shaped API source', () => {
  const COUNTIES_JSON = JSON.stringify([
    [
      'NAME',
      'RENT',
      'RENT_M',
      'B30',
      'B30_M',
      'B35',
      'B35_M',
      'state',
      'county',
    ],
    ['Alder County', '1500', '40', '10.0', '3.0', '20.0', '4.0', '98', '001'],
    [
      'Birch County',
      '-666666666',
      '-222222222',
      '12.5',
      '1.0',
      '30.0',
      '-555555555',
      '98',
      '003',
    ],
    ['Cedar County', '1700', '55', '11.0', '2.0', '25.0', '2.0', '98', '005'],
  ]);
  const STATE_JSON = JSON.stringify([
    ['NAME', 'RENT', 'RENT_M', 'B30', 'B30_M', 'B35', 'B35_M', 'state'],
    ['Example State', '1600', '10', '11.0', '0.5', '26.0', '0.5', '98'],
  ]);
  const KEY = 'k'.repeat(40);
  const census: DataSourceConfig = {
    url: 'https://api.example.gov/data/acs?get=RENT&for=county:*&in=state:98',
    dataType: DataType.COUNTY_STATISTICS,
    contentGoal: 'County figures',
    category: 'Example Community Survey',
    sourceType: 'api',
    api: { apiKeyEnvVar: 'EXAMPLE_CENSUS_KEY', apiKeyHeader: 'key' },
    bulk: {
      format: 'json',
      csv: {
        fipsColumns: ['state', 'county'],
        stateRowUrl: 'https://api.example.gov/data/acs?get=RENT&for=state:98',
        nullTokens: ['-666666666', '-222222222', '-555555555'],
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
        {
          metric: 'rent_burden_30',
          unit: 'percent',
          columns: ['B30', 'B35'],
          marginColumns: ['B30_M', 'B35_M'],
          additive: false,
        },
      ],
    },
  };
  const scope = { stateCode: 'XS', stateFips: '98' };
  let queryRaw: jest.Mock;
  let fetchSpy: jest.SpyInstance;
  const fetched = () => fetchSpy.mock.calls.map(([u]) => String(u));

  const serve = (byUrl: (url: string) => string) =>
    jest
      .spyOn(global, 'fetch')
      .mockImplementation(
        async (u) =>
          ({ ok: true, text: async () => byUrl(String(u)) }) as Response,
      );

  const syncIt = () => {
    queryRaw = jest.fn().mockResolvedValue([{ inserted: true }]);
    const db = {
      jurisdiction: {
        findMany: jest.fn().mockResolvedValue([
          { name: 'Alder County', fipsCode: '98001' },
          { name: 'Birch County', fipsCode: '98003' },
          { name: 'Cedar County', fipsCode: '98005' },
        ]),
        findFirst: jest.fn().mockResolvedValue({ id: 'state' }),
      },
      $transaction: jest.fn((fn: (tx: unknown) => Promise<void>) =>
        fn({ $queryRaw: queryRaw }),
      ),
    };
    return new CountyStatisticsSyncService(db as unknown as DbService).sync(
      [census],
      scope,
    );
  };
  const written = () =>
    queryRaw.mock.calls.map((call) => {
      const [fips, metric, , , value, margin] = call.slice(1);
      return { fips, metric, value, margin };
    });

  beforeEach(() => {
    process.env.EXAMPLE_CENSUS_KEY = KEY;
    fetchSpy = serve((u) =>
      u.includes('for=state') ? STATE_JSON : COUNTIES_JSON,
    );
  });

  afterEach(() => {
    delete process.env.EXAMPLE_CENSUS_KEY;
    jest.restoreAllMocks();
  });

  it('reads the counties and the separately published state row', async () => {
    const result = await syncIt();
    expect(written()).toEqual(
      expect.arrayContaining([
        { fips: '98001', metric: 'median_gross_rent', value: 1500, margin: 40 },
        { fips: '98', metric: 'median_gross_rent', value: 1600, margin: 10 },
      ]),
    );
    // Birch's rent is not estimated: absent, counted, not a failure.
    expect(written()).not.toContainEqual(
      expect.objectContaining({ fips: '98003', metric: 'median_gross_rent' }),
    );
    expect(result).toEqual({ created: 7, updated: 0, skipped: 1 });
  });

  it("keeps a sum at its inputs' precision, not floating-point noise", async () => {
    jest.restoreAllMocks();
    serve((u) =>
      u.includes('for=state')
        ? STATE_JSON
        : COUNTIES_JSON.replace(
            '"10.0", "3.0", "20.0", "4.0"',
            '"1.3", "5.9", "7.9", "8.4"',
          ).replace('"10.0","3.0","20.0","4.0"', '"1.3","5.9","7.9","8.4"'),
    );
    await syncIt();
    expect(written()).toContainEqual({
      fips: '98001',
      metric: 'rent_burden_30',
      value: 9.2,
      margin: 10.3,
    });
  });

  it('sums columns, combining margins as the root of the sum of squares', async () => {
    await syncIt();
    expect(written()).toContainEqual({
      fips: '98001',
      metric: 'rent_burden_30',
      value: 30,
      margin: 5,
    });
    // A no-value margin among the parts: the figure stands, without a margin.
    expect(written()).toContainEqual({
      fips: '98003',
      metric: 'rent_burden_30',
      value: 42.5,
      margin: null,
    });
  });

  it('sends the key on each request, and names neither in an error', async () => {
    await syncIt();
    expect(fetched()).toHaveLength(2);
    for (const [url, init] of fetchSpy.mock.calls) {
      expect(new URL(String(url)).searchParams.get('key')).toBe(KEY);
      // A bad key's 302 must fail, not be followed to a 200 HTML page.
      expect(init).toEqual({ redirect: 'manual' });
    }
    jest.restoreAllMocks();
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status: 302,
      statusText: 'Found',
    } as Response);
    const failure = syncIt();
    await expect(failure).rejects.toThrow('HTTP 302');
    await expect(failure).rejects.not.toThrow(KEY);
  });

  it('refuses to send its key to a state row on another host', async () => {
    const elsewhere: DataSourceConfig = {
      ...census,
      bulk: {
        ...census.bulk!,
        csv: {
          ...census.bulk!.csv!,
          stateRowUrl: 'https://elsewhere.example.com/data?for=state:98',
        },
      },
    };
    queryRaw = jest.fn();
    const db = {
      jurisdiction: {
        findMany: jest.fn().mockResolvedValue([
          { name: 'Alder County', fipsCode: '98001' },
          { name: 'Birch County', fipsCode: '98003' },
          { name: 'Cedar County', fipsCode: '98005' },
        ]),
        findFirst: jest.fn(),
      },
      $transaction: jest.fn(),
    };
    await expect(
      new CountyStatisticsSyncService(db as unknown as DbService).sync(
        [elsewhere],
        scope,
      ),
    ).rejects.toThrow('is not on https://api.example.gov');
    // Only the source's own host was called.
    expect(
      fetched().every((u) => u.startsWith('https://api.example.gov/')),
    ).toBe(true);
  });

  it('refuses to send its key over plain http', async () => {
    const plain = { ...census, url: census.url.replace('https://', 'http://') };
    queryRaw = jest.fn();
    const db = {
      jurisdiction: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ name: 'Alder County', fipsCode: '98001' }]),
        findFirst: jest.fn(),
      },
      $transaction: jest.fn(),
    };
    await expect(
      new CountyStatisticsSyncService(db as unknown as DbService).sync(
        [plain],
        scope,
      ),
    ).rejects.toThrow('a keyed source must be https');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses a metric mixing one column with a sum, or mismatched margins', async () => {
    const mixed = (metric: Record<string, unknown>) =>
      new CountyStatisticsSyncService({} as unknown as DbService).sync(
        [
          {
            ...census,
            statistics: {
              ...census.statistics!,
              metrics: [
                {
                  metric: 'rent_burden_30',
                  unit: 'percent',
                  additive: false,
                  ...metric,
                } as StatisticMetricConfig,
              ],
            },
          },
        ],
        scope,
      );
    const msg = 'must name column (and marginColumn) or columns';
    await expect(
      mixed({ columns: ['B30', 'B35'], marginColumns: ['B30_M'] }),
    ).rejects.toThrow(msg);
    await expect(
      mixed({ columns: ['B30', 'B35'], marginColumn: 'B30_M' }),
    ).rejects.toThrow(msg);
    await expect(
      mixed({ column: 'B30', marginColumns: ['B30_M', 'B35_M'] }),
    ).rejects.toThrow(msg);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses to call without its key', async () => {
    delete process.env.EXAMPLE_CENSUS_KEY;
    await expect(syncIt()).rejects.toThrow('needs EXAMPLE_CENSUS_KEY');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses a state answer that isn't the one state being synced", async () => {
    const other = STATE_JSON.replace('"98"]', '"97"]');
    jest.restoreAllMocks();
    serve((u) => (u.includes('for=state') ? other : COUNTIES_JSON));
    await expect(syncIt()).rejects.toThrow('answers for "97"');

    const two = JSON.stringify([
      ...JSON.parse(STATE_JSON),
      JSON.parse(STATE_JSON)[1],
    ]);
    jest.restoreAllMocks();
    serve((u) => (u.includes('for=state') ? two : COUNTIES_JSON));
    await expect(syncIt()).rejects.toThrow("the state's one row, not 2");
  });

  it('refuses an answer that is not a JSON grid', async () => {
    jest.restoreAllMocks();
    serve(() => '<html>invalid key</html>');
    await expect(syncIt()).rejects.toThrow('did not answer with JSON');
    jest.restoreAllMocks();
    serve(() => '{"rows": []}');
    await expect(syncIt()).rejects.toThrow('not an array of rows');
  });

  it('still fails on a cell that is no number and no listed no-value code', async () => {
    jest.restoreAllMocks();
    serve((u) =>
      u.includes('for=state')
        ? STATE_JSON
        : COUNTIES_JSON.replace('"-666666666"', '"-999999999"'),
    );
    await expect(syncIt()).rejects.toThrow(
      '"-999999999" is negative, which no figure can be',
    );
  });
});

/**
 * A grouped sheet, as the Department of Finance's E-1 lays one out (#1487):
 * each county's row, its cities, then its unincorporated balance. Synthetic
 * state "98": Alder has a city named Alder; Birch has a city named Cedar
 * (another county's name) after its first, as San Joaquin sits in Fresno's
 * list; Cedar has no cities; Elm is a consolidated city-county.
 */
describe('a grouped sheet (xlsx.groups)', () => {
  const GROUPED = [
    ['Population Estimates', '', ''],
    ['State/County/City', 'Pop 2025', 'Pop 2026'],
    ['Example State', '', '1000'],
    ['Alder', '', '400'],
    ['Alder', '', '100'],
    ['Oakton', '', '200'],
    ['Unincorporated', '', '100'],
    ['Birch', '', '300'],
    ['Pinewood', '', '150'],
    ['Cedar', '', '50'],
    ['Unincorporated', '', '100'],
    ['Cedar', '', '200'],
    ['Elm', '', '100'],
    ['', '', ''],
    ['Department of Finance', '', ''],
  ];
  const fipsByName = new Map([
    ['alder', '98001'],
    ['birch', '98003'],
    ['cedar', '98005'],
    ['elm', '98007'],
  ]);
  const scope = { stateCode: 'XS', stateFips: STATE };
  const metrics: StatisticMetricConfig[] = [
    { metric: 'population', unit: 'people', valueColumn: 2 },
    {
      metric: 'unincorporated_population',
      unit: 'people',
      valueColumn: 2,
      read: 'member',
      additive: false,
    },
    {
      metric: 'unincorporated_share',
      unit: 'percent',
      valueColumn: 2,
      read: 'memberShare',
      additive: false,
    },
  ];
  const source = (groups: Record<string, unknown> = {}): DataSourceConfig => ({
    ...csvSource,
    bulk: {
      format: 'xlsx',
      xlsx: {
        sheet: 2,
        excludeLabels: ['Example State'],
        groups: {
          memberLabel: 'Unincorporated',
          whenNoMembers: 'total',
          consolidated: ['Elm'],
          ...groups,
        },
      },
    },
  });
  const read = (grid: string[][] = GROUPED, groups = {}) => {
    mockGrid = grid;
    return readSheetFigures(
      source(groups),
      Buffer.from(''),
      metrics,
      fipsByName,
      scope,
    );
  };
  const values = (f: ReturnType<typeof read>, fips: string) =>
    Object.fromEntries([...(f.get(fips) ?? [])].map(([m, v]) => [m, v.value]));

  afterEach(() => {
    mockGrid = GRID;
  });

  it("reads each county's total, its unincorporated balance and share", () => {
    const f = read();
    expect(values(f, '98001')).toEqual({
      population: 400,
      unincorporated_population: 100,
      unincorporated_share: 25,
    });
    // The state's own row has only its total.
    expect(values(f, STATE)).toEqual({ population: 1000 });
  });

  it("keeps a city named for another county in its own county's group", () => {
    // Birch is still short when "Cedar" the city arrives.
    expect(values(read(), '98003')).toEqual({
      population: 300,
      unincorporated_population: 100,
      unincorporated_share: 33.3,
    });
  });

  it("fails, not guesses, when a county's first city has another county's name", () => {
    // An empty group can't be told from a county with no cities, so "Cedar"
    // starts a group; what it then gathers can't add up, and the sync stops.
    const swapped: Record<number, string[]> = {
      8: ['Cedar', '', '50'],
      9: ['Pinewood', '', '150'],
    };
    const first = GROUPED.map((r, i) => swapped[i] ?? r);
    expect(() => read(first)).toThrow('so the groups were misread');
  });

  it('reads a county with no cities as all unincorporated, a consolidated one as none', () => {
    const f = read();
    expect(values(f, '98005').unincorporated_share).toBe(100);
    expect(values(f, '98007')).toEqual({
      population: 100,
      unincorporated_population: 0,
      unincorporated_share: 0,
    });
  });

  it("refuses a group whose rows don't sum to its county", () => {
    const short = GROUPED.map((r) =>
      r[0] === 'Oakton' ? ['Oakton', '', '199'] : r,
    );
    // Alder never adds up, so it keeps gathering rows: the sum named is
    // larger than one short, but it is Alder that fails, and nothing is read.
    expect(() => read(short)).toThrow(
      /Alder: its rows sum to \d+, not its total 400/,
    );
  });

  it('refuses cities with no balance row, and an empty county it is not told about', () => {
    const noBalance = GROUPED.filter(
      (r, i) => !(r[0] === 'Unincorporated' && i === 6),
    ).map((r) => (r[0] === 'Oakton' ? ['Oakton', '', '300'] : r));
    expect(() => read(noBalance)).toThrow(
      'has rows but no "Unincorporated" row',
    );
    expect(() =>
      read(GROUPED, { whenNoMembers: undefined, consolidated: ['Elm'] }),
    ).toThrow('Cedar: no rows under the county');
  });

  it('refuses a sheet of counties alone: the wrong sheet, not a grouped one', () => {
    const countiesOnly = [
      ['Example State', '', '1000'],
      ['Alder', '', '400'],
      ['Birch', '', '300'],
      ['Cedar', '', '200'],
      ['Elm', '', '100'],
    ];
    expect(() => read(countiesOnly)).toThrow(
      "lists no county with rows under it, so it isn't the grouped sheet",
    );
  });

  it('refuses a consolidated name that matches no empty county', () => {
    // Alder has rows under it; "Elmm" is no county at all.
    expect(() => read(GROUPED, { consolidated: ['Alder'] })).toThrow(
      'names "Alder" consolidated',
    );
    expect(() => read(GROUPED, { consolidated: ['Elmm'] })).toThrow(
      'names "Elmm" consolidated',
    );
    // Matched as county names are: "Elm County" is Elm.
    expect(
      values(read(GROUPED, { consolidated: ['Elm County'] }), '98007'),
    ).toEqual({
      population: 100,
      unincorporated_population: 0,
      unincorporated_share: 0,
    });
  });

  it('refuses grouped metrics reading different columns', () => {
    mockGrid = GROUPED;
    expect(() =>
      readSheetFigures(
        source(),
        Buffer.from(''),
        [metrics[0], { ...metrics[1], valueColumn: 1 }],
        fipsByName,
        scope,
      ),
    ).toThrow('must all read one valueColumn');
  });

  it('refuses a member metric left additive, which has no state figure', async () => {
    const additive: DataSourceConfig = {
      ...source(),
      category: 'Example',
      statistics: {
        ...csvSource.statistics!,
        metrics: [{ ...metrics[1], additive: undefined }],
      },
    };
    await expect(
      new CountyStatisticsSyncService({} as unknown as DbService).sync(
        [additive],
        scope,
      ),
    ).rejects.toThrow('set additive: false');
  });

  it('refuses a member metric on a sheet that is not grouped', async () => {
    const flat: DataSourceConfig = {
      ...csvSource,
      category: 'Example',
      statistics: { ...csvSource.statistics!, metrics: [metrics[1]] },
    };
    await expect(
      new CountyStatisticsSyncService({} as unknown as DbService).sync(
        [flat],
        scope,
      ),
    ).rejects.toThrow('only a grouped sheet (xlsx.groups) has');
  });
});

/**
 * A file that names its counties rather than coding them (#1488), as the
 * State Controller's open data does, and a county the source doesn't report.
 * Synthetic state "98"; Elm files as a city, so this source omits it.
 */
describe('a file keyed by county name, with a county it does not cover', () => {
  const SPENDING = [
    'entity_name,fiscal_year,total_expenditures,estimated_population,expenditures_per_capita',
    'Alder,2024,4000000,1000,4000',
    'Birch,2024,9000000,2000,4500',
    'Cedar,2024,15000000,3000,5000',
    'Alder,2023,3900000,990,3939',
  ].join('\n');
  const scope = { stateCode: 'XS', stateFips: STATE };
  const controller: DataSourceConfig = {
    url: 'https://data.example.gov/resource/spending.csv',
    dataType: DataType.COUNTY_STATISTICS,
    contentGoal: 'County spending',
    category: 'Example State Controller',
    sourceType: 'bulk_download',
    bulk: {
      format: 'csv',
      csv: { countyColumn: 'entity_name', rowFilter: { fiscal_year: '2024' } },
    },
    statistics: {
      vintage: 'FY 2023–24',
      asOf: '2024-06-30',
      metrics: [
        {
          metric: 'total_spending',
          unit: 'usd',
          column: 'total_expenditures',
          additive: false,
        },
        {
          metric: 'spending_per_resident',
          unit: 'usd',
          column: 'expenditures_per_capita',
          additive: false,
        },
      ],
      notCovered: [
        { county: 'Elm', reason: 'files with the Controller as a city' },
      ],
    },
  };
  let queryRaw: jest.Mock;
  const syncIt = (source: DataSourceConfig, text = SPENDING) => {
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      text: async () => text,
    } as Response);
    queryRaw = jest.fn().mockResolvedValue([{ inserted: true }]);
    const db = {
      jurisdiction: {
        findMany: jest.fn().mockResolvedValue([
          { name: 'Alder County', fipsCode: '98001' },
          { name: 'Birch County', fipsCode: '98003' },
          { name: 'Cedar County', fipsCode: '98005' },
          { name: 'Elm County', fipsCode: '98007' },
        ]),
        findFirst: jest.fn().mockResolvedValue({ id: 'state' }),
      },
      $transaction: jest.fn((fn: (tx: unknown) => Promise<void>) =>
        fn({ $queryRaw: queryRaw }),
      ),
    };
    return new CountyStatisticsSyncService(db as unknown as DbService).sync(
      [source],
      scope,
    );
  };
  const written = () => writtenRows(queryRaw);

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('matches counties by name, keeps the filtered year, and leaves the uncovered county out', async () => {
    const result = await syncIt(controller);
    expect(result).toEqual({ created: 6, updated: 0, skipped: 0 });
    expect(written()).toEqual(
      expect.arrayContaining([
        '98001 total_spending 4000000',
        '98001 spending_per_resident 4000',
        '98005 spending_per_resident 5000',
      ]),
    );
    expect(written().some((w) => w.startsWith('98007'))).toBe(false);
  });

  it('still requires every covered county', async () => {
    const noCedar = SPENDING.split('\n')
      .filter((l) => !l.startsWith('Cedar'))
      .join('\n');
    await expect(syncIt(controller, noCedar)).rejects.toThrow(
      'no row for 1 county (98005)',
    );
  });

  it('refuses the uncovered county turning up: the config is stale', async () => {
    await expect(
      syncIt(controller, `${SPENDING}\nElm,2024,500000,100,5000`),
    ).rejects.toThrow(/update notCovered/);
  });

  it('refuses a name that is no county, and an uncovered one that is no county', async () => {
    await expect(
      syncIt(controller, `${SPENDING}\nAlderr,2024,1,1,1`),
    ).rejects.toThrow('names "Alderr", which is no county of this state');
    jest.restoreAllMocks();
    const typo: DataSourceConfig = {
      ...controller,
      statistics: {
        ...controller.statistics!,
        notCovered: [{ county: 'Elmm', reason: 'x' }],
      },
    };
    await expect(syncIt(typo)).rejects.toThrow(
      'doesn\'t cover "Elmm", which is no county of this state',
    );
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('refuses, before fetching, a layout naming places both ways or neither', async () => {
    const layout = (csv: Record<string, unknown>): DataSourceConfig => ({
      ...controller,
      bulk: { format: 'csv', csv: csv as never },
    });
    for (const csv of [
      { countyColumn: 'entity_name', fipsColumns: ['STATE'] },
      { rowFilter: { fiscal_year: '2024' } },
    ]) {
      jest.restoreAllMocks();
      await expect(syncIt(layout(csv))).rejects.toThrow(
        'exactly one of fipsColumns and countyColumn',
      );
    }
    jest.restoreAllMocks();
    await expect(
      syncIt(
        layout({
          countyColumn: 'entity_name',
          stateRowUrl: 'https://data.example.gov/state.csv',
        }),
      ),
    ).rejects.toThrow("which a file keyed by countyColumn doesn't have");
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('refuses one county named two ways', async () => {
    await expect(
      syncIt(controller, `${SPENDING}\nAlder County,2024,4000000,1000,4000`),
    ).rejects.toThrow('more than one row for 98001');
  });

  it("reads a name-keyed file's state row by aggregateFilter", async () => {
    const withState: DataSourceConfig = {
      ...controller,
      bulk: {
        format: 'csv',
        csv: {
          countyColumn: 'entity_name',
          rowFilter: { fiscal_year: '2024' },
          aggregateFilter: { entity_name: 'Example State' },
        },
      },
    };
    await syncIt(
      withState,
      `${SPENDING}\nExample State,2024,30000000,6100,4918`,
    );
    expect(written()).toContain('98 spending_per_resident 4918');
  });
});

/**
 * A PDF table (#1489), read through the sheet layout: a Statement of Vote's
 * participation statistics, with footnote stars after some counties' names,
 * percent cells, and a state total row that prints no percentages.
 * Synthetic state "98".
 */
describe('a PDF table (format: pdf)', () => {
  const PDF_GRID = [
    ['VOTER PARTICIPATION STATISTICS BY COUNTY'],
    ['County', 'Registered', 'Total Voters', 'Turnout'],
    ['Alder *', '1,000', '500', '50.00%'],
    ['Birch **', '2,000', '900', '45.00%'],
    ['Cedar', '3,000', '1,200', '40.00%'],
    ['State Total', '6,000', '2,600', ''],
    ['Percent', '', '', '43.33%'],
    ["*Voter's Choice Act county"],
  ];
  const scope = { stateCode: 'XS', stateFips: STATE };
  const sov: DataSourceConfig = {
    url: 'https://elections.example.gov/sov/participation.pdf',
    dataType: DataType.COUNTY_STATISTICS,
    contentGoal: 'Turnout by county',
    category: 'Example Secretary of State, Statement of Vote',
    sourceType: 'bulk_download',
    bulk: {
      format: 'pdf',
      xlsx: {
        labelColumn: 0,
        labelCleanup: '\\s*\\*+$',
        excludeLabels: ['State Total'],
        columns: 3,
      },
    },
    statistics: {
      vintage: 'June 2, 2026 primary',
      asOf: '2026-06-02',
      metrics: [
        { metric: 'registered_voters', unit: 'people', valueColumn: 1 },
        { metric: 'ballots_cast', unit: 'people', valueColumn: 2 },
        {
          metric: 'turnout_registered',
          unit: 'percent',
          valueColumn: 3,
          additive: false,
          ratioOf: {
            numerator: 'ballots_cast',
            denominator: 'registered_voters',
          },
        },
      ],
    },
  };
  let queryRaw: jest.Mock;
  const syncIt = (
    grid: string[][] = PDF_GRID,
    source: DataSourceConfig = sov,
  ) => {
    mockPdfGrid = grid;
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(0),
    } as Response);
    queryRaw = jest.fn().mockResolvedValue([{ inserted: true }]);
    const db = {
      jurisdiction: {
        findMany: jest.fn().mockResolvedValue([
          { name: 'Alder County', fipsCode: '98001' },
          { name: 'Birch County', fipsCode: '98003' },
          { name: 'Cedar County', fipsCode: '98005' },
        ]),
        findFirst: jest.fn().mockResolvedValue({ id: 'state' }),
      },
      $transaction: jest.fn((fn: (tx: unknown) => Promise<void>) =>
        fn({ $queryRaw: queryRaw }),
      ),
    };
    return new CountyStatisticsSyncService(db as unknown as DbService).sync(
      [source],
      scope,
    );
  };
  const written = () => writtenRows(queryRaw);

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('matches starred labels, reads percent cells, and reconciles to the state', async () => {
    const result = await syncIt();
    expect(written()).toEqual(
      expect.arrayContaining([
        '98001 registered_voters 1000',
        '98003 turnout_registered 45',
        '98 ballots_cast 2600',
      ]),
    );
    // The state's turnout is printed on another row: no state figure, noted.
    expect(written().some((w) => w.startsWith('98 turnout'))).toBe(false);
    expect(result).toEqual({ created: 11, updated: 0, skipped: 1 });
  });

  it("refuses a county's blank cell: only the state's row may leave one", async () => {
    const blank = PDF_GRID.map((r) =>
      r[0] === 'Cedar' ? ['Cedar', '3,000', '1,200', ''] : r,
    );
    await expect(syncIt(blank)).rejects.toThrow('"" is not a number');
  });

  it('refuses a percent sign on a figure that is not a percent', async () => {
    const percent = PDF_GRID.map((r) =>
      r[0] === 'Cedar' ? ['Cedar', '3,000', '40%', '40.00%'] : r,
    );
    await expect(syncIt(percent)).rejects.toThrow('"40%" is not a number');
  });

  it("passes the layout's column count to the PDF reader", async () => {
    mockPdfOptions.length = 0;
    await syncIt();
    expect(mockPdfOptions).toEqual([{ columns: 3 }]);
  });

  it('refuses a turnout that is not ballots over registered: the column beside it', async () => {
    // A plausible percent from the next column, read as Birch's turnout.
    const beside = PDF_GRID.map((r) =>
      r[0] === 'Birch **' ? ['Birch **', '2,000', '900', '95.00%'] : r,
    );
    await expect(syncIt(beside)).rejects.toThrow(
      '98003 turnout_registered is 95, but ballots_cast over registered_voters is 45.00',
    );
  });

  it('refuses a percent over 100', async () => {
    const over = PDF_GRID.map((r) =>
      r[0] === 'Cedar' ? ['Cedar', '3,000', '1,200', '140.00%'] : r,
    );
    await expect(syncIt(over)).rejects.toThrow('"140.00" is over 100');
  });

  it('refuses a pdf given a csv layout', async () => {
    const csv: DataSourceConfig = {
      ...sov,
      bulk: { ...sov.bulk!, csv: { fipsColumns: ['STATE'] } },
    };
    await expect(syncIt(PDF_GRID, csv)).rejects.toThrow(
      "is a pdf table, read through bulk.xlsx's layout, not bulk.csv",
    );
  });

  it('fails reconciliation when a column was misread', async () => {
    const shifted = PDF_GRID.map((r) =>
      r[0] === 'Birch **' ? ['Birch **', '2,000', '45.00', '45.00%'] : r,
    );
    await expect(syncIt(shifted)).rejects.toThrow('does not reconcile');
  });
});
