/**
 * Reading county figures (#1485), from synthetic files: a made-up state "98"
 * with three counties, laid out as a state's statistical agencies lay out
 * theirs.
 */
import { DataType, type DataSourceConfig } from '@opuspopuli/common';
import {
  assertComplete,
  assertReconciles,
  readDelimitedFigures,
  readSheetFigures,
} from './county-statistics-sync.service';

jest.mock('@opuspopuli/scraping-pipeline', () => ({
  parseXlsxGrid: () => [
    ['County', 'Population', 'Median age'],
    ['Alder', '1,000', '40'],
    ['Birch', '2000', '35'],
    ['Birch (percent)', '50%', ''],
    ['Cedar', '3000', '30'],
    ['State Total', '6000', '33'],
  ],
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
});

describe('assertComplete', () => {
  const figures = () =>
    readDelimitedFigures(csvSource, CSV, csvSource.statistics!.metrics, STATE);

  it('passes every county and the state', () => {
    expect(() => assertComplete('u', figures(), COUNTIES, STATE)).not.toThrow();
  });

  it('refuses a missing county, a missing state row, or a stranger', () => {
    expect(() =>
      assertComplete('u', figures(), new Set([...COUNTIES, '98007']), STATE),
    ).toThrow('no row for 1 county (98007)');
    const noState = figures();
    noState.delete(STATE);
    expect(() => assertComplete('u', noState, COUNTIES, STATE)).toThrow(
      'no state row',
    );
    expect(() =>
      assertComplete('u', figures(), new Set(['98001', '98003']), STATE),
    ).toThrow("aren't this state's counties (98005)");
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
