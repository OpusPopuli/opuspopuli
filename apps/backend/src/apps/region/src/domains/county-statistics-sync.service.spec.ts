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
jest.mock('@opuspopuli/scraping-pipeline', () => ({
  parseXlsxGrid: () => mockGrid,
}));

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
    ).toThrow("aren't this state's counties (98005)");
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
