import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '@opuspopuli/relationaldb-provider';
import {
  DataType,
  type CountyStatisticsConfig,
  type DataSourceConfig,
  type StatisticMetricConfig,
  type XlsxGroupsConfig,
} from '@opuspopuli/common';
import { parsePdfGrid, parseXlsxGrid } from '@opuspopuli/scraping-pipeline';
import {
  countyFipsByName,
  fetchOk,
  normalizeCountyName,
  parseDelimited,
} from './county-sheets';

/** One metric's figure for one place, as read. */
interface Figure {
  value: number;
  margin: number | null;
}

/** A source's rows: each place's figures by metric, the state's included. */
type FiguresByFips = Map<string, Map<string, Figure>>;

/** Where the counties and their state live, for one sync. */
export interface StatisticsScope {
  /** Two-letter code, to find the state's counties among jurisdictions. */
  stateCode: string;
  /** Two-digit FIPS: where the state's own row is filed. */
  stateFips: string;
}

/** A row ready to write. */
interface StatisticRow {
  fips: string;
  metric: string;
  vintage: string;
  /** `YYYY-MM-DD`, bound as text so no time zone can move the day. */
  asOf: string;
  value: number;
  marginOfError: number | null;
  unit: string;
  sourceId: string;
  sourceName: string;
  sourceUrl: string;
}

/** Long enough for every county's every figure from every source. */
const WRITE_TX_TIMEOUT_MS = 60_000;

/**
 * County figures from a region's configured sources (#1485, plan §5.1): one
 * generic handler, so a new figure is a `statistics.metrics` entry in the
 * region's config, never a column, a branch here and a GraphQL field.
 *
 * Read the way county thresholds are (#1107): a `bulk.csv` file keyed by
 * FIPS, or a `bulk.xlsx` pivot keyed by county name, each with the state's
 * own row identified where the source has one (`aggregateFilter`,
 * `excludeLabels`). An additive metric's counties must sum to that row, which
 * is what proves the parse read the right column; a median or a rate doesn't
 * add up and isn't summed. A row repeated for the same place is an error, not
 * a value that silently replaces the first.
 *
 * All or nothing: every county (and the state, where the source has its
 * row), for every metric of every source, in one transaction, or none. A
 * county missing from a file renders as an absent figure that looks like
 * data, which is worse than an obvious failure.
 */
@Injectable()
export class CountyStatisticsSyncService {
  private readonly logger = new Logger(CountyStatisticsSyncService.name);

  constructor(private readonly db: DbService) {}

  /**
   * Write every source's figures, or none. `skipped` counts the figures a
   * source says it has none of (`nullTokens`): left out, not failed.
   */
  async sync(
    sources: DataSourceConfig[],
    scope: StatisticsScope,
  ): Promise<{ created: number; updated: number; skipped: number }> {
    // Every config is checked before anything is fetched.
    const configs = configsOf(sources);
    const fipsByName = await countyFipsByName(this.db, scope.stateCode);
    const counties = new Set(fipsByName.values());
    if (counties.size === 0) {
      throw new Error(
        `County statistics: no counties loaded for ${scope.stateCode}; load boundaries first`,
      );
    }

    // Which counties each source must have: resolved before any fetch.
    const covered = sources.map((source, i) =>
      coveredCounties(source.url, configs[i], counties, fipsByName),
    );

    const rows: StatisticRow[] = [];
    let absent = 0;
    for (const [i, source] of sources.entries()) {
      const config = configs[i];
      const figures = await this.readFigures(source, fipsByName, scope);
      const reconciled = config.metrics.filter((m) => m.additive !== false);
      assertComplete(source.url, figures, covered[i], scope.stateFips, {
        stateRowRequired: reconciled.length > 0,
      });
      for (const metric of reconciled) {
        assertReconciles(source.url, metric.metric, figures, scope.stateFips);
      }
      assertRatios(source.url, config, figures);
      const sourceRows = toRows(source, config, figures);
      absent += this.noteAbsent(source, config, figures, scope.stateFips);
      rows.push(...sourceRows);
    }
    if (rows.some((r) => r.fips === scope.stateFips)) {
      await this.assertStateLoaded(scope);
    }
    return { ...(await this.persist(rows)), skipped: absent };
  }

  /**
   * Figures the publisher says it has none of (`nullTokens`), named in the
   * log: a county's median rent the ACS couldn't estimate is a fact about the
   * source, not a failed read, but an operator should see which.
   */
  private noteAbsent(
    source: DataSourceConfig,
    config: CountyStatisticsConfig,
    figures: FiguresByFips,
    stateFips: string,
  ): number {
    // A grouped sheet's state row has only totals: its member figures are
    // absent by design, not a gap in the source.
    const expected = (fips: string, m: StatisticMetricConfig) =>
      fips !== stateFips || (m.read ?? 'total') === 'total';
    const absent = [...figures].flatMap(([fips, byMetric]) =>
      config.metrics
        .filter((m) => expected(fips, m) && !byMetric.has(m.metric))
        .map((m) => `${fips} ${m.metric}`),
    );
    if (absent.length > 0) {
      this.logger.warn(
        `County statistics: ${source.url} publishes no figure for ${absent.length} (${absent.slice(0, 10).join(', ')})`,
      );
    }
    return absent.length;
  }

  /** The state's own jurisdiction, which its row is filed under. */
  private async assertStateLoaded(scope: StatisticsScope): Promise<void> {
    const state = await this.db.jurisdiction.findFirst({
      where: { fipsCode: scope.stateFips, type: 'STATE' },
      select: { id: true },
    });
    if (!state) {
      throw new Error(
        `County statistics: no STATE jurisdiction with code ${scope.stateFips}, so the state's row has nowhere to be filed`,
      );
    }
  }

  /** The source's figures, by the layout its `bulk` block declares. */
  private async readFigures(
    source: DataSourceConfig,
    fipsByName: Map<string, string>,
    scope: StatisticsScope,
  ): Promise<FiguresByFips> {
    const metrics = source.statistics?.metrics ?? [];
    const { csv, xlsx } = source.bulk ?? {};
    if (source.bulk?.format === 'pdf' && csv) {
      throw new Error(
        `${DataType.COUNTY_STATISTICS} source ${source.url} is a pdf table, read through bulk.xlsx's layout, not bulk.csv`,
      );
    }
    if (csv && xlsx) {
      throw new Error(
        `${DataType.COUNTY_STATISTICS} source ${source.url} declares both bulk.csv and bulk.xlsx`,
      );
    }
    if (csv) {
      const rows = rowsOf(
        source,
        await fetchText(source, source.url),
        source.url,
      );
      const figures = readTableFigures(
        source,
        rows,
        metrics,
        scope.stateFips,
        fipsByName,
      );
      if (csv.stateRowUrl) {
        const url = csv.stateRowUrl;
        const stateRows = rowsOf(source, await fetchText(source, url), url);
        const state = readStateRow(
          source,
          stateRows,
          metrics,
          scope.stateFips,
          url,
        );
        addOnce(figures, scope.stateFips, state, source.url);
      }
      return figures;
    }
    if (xlsx) {
      const body = Buffer.from(await (await fetchOk(source.url)).arrayBuffer());
      if (source.bulk?.format === 'pdf') {
        const grid = await parsePdfGrid(body, { columns: xlsx.columns });
        return readGridFigures(source, grid, metrics, fipsByName, scope);
      }
      return readSheetFigures(source, body, metrics, fipsByName, scope);
    }
    throw new Error(
      `${DataType.COUNTY_STATISTICS} source ${source.url} has neither bulk.csv nor bulk.xlsx`,
    );
  }

  /**
   * Upsert every row on (fips, metric, vintage), in one transaction: one
   * statement a row, as the election calendar writes (`xmax = 0` is a new
   * row).
   */
  private async persist(
    rows: StatisticRow[],
  ): Promise<{ created: number; updated: number; skipped: number }> {
    const retrievedAt = new Date();
    let created = 0;
    let updated = 0;
    await this.db.$transaction(
      async (tx) => {
        for (const r of rows) {
          const [row] = await tx.$queryRaw<{ inserted: boolean }[]>`
            INSERT INTO county_statistics (
              fips, metric, vintage, as_of, value, margin_of_error, unit,
              source_id, source_name, source_url, retrieved_at, updated_at
            ) VALUES (
              ${r.fips}, ${r.metric}, ${r.vintage}, ${r.asOf}::date,
              ${r.value}::numeric, ${r.marginOfError}::numeric, ${r.unit},
              ${r.sourceId}, ${r.sourceName}, ${r.sourceUrl}, ${retrievedAt},
              now()
            )
            ON CONFLICT (fips, metric, vintage) DO UPDATE SET
              as_of = EXCLUDED.as_of,
              value = EXCLUDED.value,
              margin_of_error = EXCLUDED.margin_of_error,
              unit = EXCLUDED.unit,
              source_id = EXCLUDED.source_id,
              source_name = EXCLUDED.source_name,
              source_url = EXCLUDED.source_url,
              retrieved_at = EXCLUDED.retrieved_at,
              updated_at = now()
            RETURNING (xmax = 0) AS inserted
          `;
          if (row?.inserted) created++;
          else updated++;
        }
      },
      { timeout: WRITE_TX_TIMEOUT_MS },
    );
    this.logger.log(
      `County statistics: ${rows.length} row(s), ${created} new, ${updated} updated`,
    );
    return { created, updated, skipped: 0 };
  }
}

/**
 * A source's text, with its API key added to the request where it has one.
 * The key goes in the URL fetched and nowhere else: errors and logs name the
 * configured URL, which never holds it.
 */
async function fetchText(
  source: DataSourceConfig,
  url: string,
): Promise<string> {
  const api = source.api;
  if (!api?.apiKeyEnvVar) return (await fetchOk(url)).text();
  if (!url.startsWith('https://')) {
    throw new Error(
      `County statistics: ${url} would send ${api.apiKeyEnvVar} unencrypted; a keyed source must be https`,
    );
  }
  // The key belongs to the source's API: a stateRowUrl on another host,
  // mistyped or not, must not receive it.
  if (new URL(url).origin !== new URL(source.url).origin) {
    throw new Error(
      `County statistics: ${url} is not on ${new URL(source.url).origin}, so it does not get ${api.apiKeyEnvVar}`,
    );
  }
  const key = process.env[api.apiKeyEnvVar];
  if (!key || !api.apiKeyHeader) {
    throw new Error(
      `County statistics: ${source.url} needs ${api.apiKeyEnvVar}${api.apiKeyHeader ? '' : ' and api.apiKeyHeader'}; the API refuses requests without a key`,
    );
  }
  const keyed = new URL(url);
  keyed.searchParams.set(api.apiKeyHeader, key);
  return (await fetchOk(keyed.toString(), { shownAs: url })).text();
}

/** Each source's statistics block, checked, with no metric supplied twice. */
function configsOf(sources: DataSourceConfig[]): CountyStatisticsConfig[] {
  const seen = new Set<string>();
  return sources.map((source) => {
    const config = configOf(source);
    for (const m of config.metrics) {
      const key = `${m.metric}|${config.vintage}`;
      if (seen.has(key)) {
        throw new Error(
          `County statistics: ${m.metric} (${config.vintage}) comes from more than one source; ${source.url} is the second`,
        );
      }
      seen.add(key);
    }
    return config;
  });
}

/** A source's statistics block: named, dated, each metric once. */
function configOf(source: DataSourceConfig): CountyStatisticsConfig {
  const config = source.statistics;
  if (!config) {
    throw new Error(
      `${DataType.COUNTY_STATISTICS} source ${source.url} has no statistics block`,
    );
  }
  if (!source.category) {
    throw new Error(
      `County statistics: ${source.url} has no category, the source name a reader sees`,
    );
  }
  if (!isCalendarDay(config.asOf)) {
    throw new Error(
      `County statistics: ${source.url} asOf "${config.asOf}" is not a real YYYY-MM-DD day`,
    );
  }
  assertPlaceShape(source);
  for (const m of config.metrics) {
    assertColumnsShape(source.url, m);
    assertGroupedRead(source, m);
  }
  const names = config.metrics.map((m) => m.metric);
  const repeated = names.filter((n, i) => names.indexOf(n) !== i);
  if (repeated.length > 0) {
    throw new Error(
      `County statistics: ${source.url} names ${repeated[0]} more than once`,
    );
  }
  return config;
}

/**
 * A metric reads one column (with its margin) or sums several (with one
 * margin each, or none): a margin built from the wrong number of terms would
 * be stored without complaint.
 */
function assertColumnsShape(url: string, m: StatisticMetricConfig): void {
  const sums = m.columns !== undefined;
  const ok = sums
    ? !m.column &&
      !m.marginColumn &&
      (m.marginColumns === undefined ||
        m.marginColumns.length === m.columns?.length)
    : m.marginColumns === undefined;
  if (!ok) {
    throw new Error(
      `County statistics: ${url} metric ${m.metric} must name column (and marginColumn) or columns (and one marginColumn each), not a mix`,
    );
  }
}

/**
 * A csv names its places one way, checked before anything is fetched: by
 * FIPS columns or by county name. A state row from `stateRowUrl` is found by
 * its FIPS, so a file keyed by name can't have one.
 */
function assertPlaceShape(source: DataSourceConfig): void {
  const csv = source.bulk?.csv;
  if (!csv) return;
  if (Boolean(csv.fipsColumns) === Boolean(csv.countyColumn)) {
    throw new Error(
      `County statistics: ${source.url} bulk.csv must name its places by exactly one of fipsColumns and countyColumn`,
    );
  }
  if (csv.countyColumn && csv.stateRowUrl) {
    throw new Error(
      `County statistics: ${source.url} reads its state row from stateRowUrl by FIPS, which a file keyed by countyColumn doesn't have`,
    );
  }
}

/**
 * A `member` or `memberShare` metric needs a grouped sheet, and can't be
 * additive: the state's row has no member to reconcile against.
 */
function assertGroupedRead(
  source: DataSourceConfig,
  m: StatisticMetricConfig,
): void {
  const xlsx = source.bulk?.xlsx;
  if (xlsx?.groups && xlsx.skipRowPattern) {
    throw new Error(
      `County statistics: ${source.url} sets skipRowPattern on a grouped sheet, where every row counts toward its group`,
    );
  }
  if ((m.read ?? 'total') === 'total') return;
  if (!xlsx?.groups) {
    throw new Error(
      `County statistics: ${source.url} metric ${m.metric} reads "${m.read}", which only a grouped sheet (xlsx.groups) has`,
    );
  }
  if (m.additive !== false) {
    throw new Error(
      `County statistics: ${source.url} metric ${m.metric} reads "${m.read}", which has no state figure to reconcile; set additive: false`,
    );
  }
}

/** `YYYY-MM-DD` naming a day that exists: not Feb 30, which Date rolls on. */
function isCalendarDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const date = new Date(`${day}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(day);
}

/** A plain decimal, thousands commas allowed: not hex, not an exponent. */
const PLAIN_NUMBER = /^-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;

/**
 * A cell as a number, or an error naming where it came from.
 *
 * Never negative: no unit a figure can have (usd, percent, people, years,
 * count) goes below zero, and neither does a margin. A negative cell is a
 * publisher's code, such as the ACS's `-999999999`, which parses as a number
 * and would be stored as one. Listed in `nullTokens`, it reads as no figure;
 * unlisted, it fails here.
 */
function numberAt(cell: string | undefined, where: string): number {
  const text = (cell ?? '').trim();
  if (!PLAIN_NUMBER.test(text)) {
    throw new Error(`${where}: "${cell ?? ''}" is not a number`);
  }
  const value = Number(text.replace(/,/g, ''));
  if (value < 0) {
    throw new Error(
      `${where}: "${text}" is negative, which no figure can be; if it is the publisher's code for no figure, list it in nullTokens`,
    );
  }
  return value;
}

/** Where one metric is read: its value column(s), summed, and margin(s). */
interface MetricColumns {
  metric: string;
  /** A percent metric's cells may carry their "%" sign. */
  percent?: boolean;
  values: number[];
  margins: number[];
}

/**
 * One metric's figure, or null where the publisher says it has none (a
 * `nullTokens` cell). Summed columns combine their margins as the square
 * root of the sum of squares; a no-value margin is stored as no margin.
 */
function figureAt(
  row: string[],
  c: MetricColumns,
  nullTokens: ReadonlySet<string>,
  where: string,
): Figure | null {
  const cells = c.values.map((i) =>
    c.percent ? (row[i] ?? '').trim().replace(/%$/, '') : row[i],
  );
  if (c.percent) assertPercents(cells, nullTokens, `${where} ${c.metric}`);
  if (cells.some((cell) => nullTokens.has((cell ?? '').trim()))) return null;
  const value = roundTo(
    cells.reduce(
      (sum, cell) => sum + numberAt(cell, `${where} ${c.metric}`),
      0,
    ),
    decimalsOf(cells),
  );
  const marginCells = c.margins.map((i) => row[i]);
  if (
    marginCells.length === 0 ||
    marginCells.some((cell) => nullTokens.has((cell ?? '').trim()))
  ) {
    return { value, margin: null };
  }
  const margins = marginCells.map((cell) =>
    numberAt(cell, `${where} ${c.metric} margin`),
  );
  const margin =
    margins.length === 1
      ? margins[0]
      : roundTo(
          Math.sqrt(margins.reduce((sum, m) => sum + m * m, 0)),
          decimalsOf(marginCells),
        );
  return { value, margin };
}

/** A percent is at most 100: anything more is another column's figure. */
function assertPercents(
  cells: (string | undefined)[],
  nullTokens: ReadonlySet<string>,
  where: string,
): void {
  for (const cell of cells) {
    const text = (cell ?? '').trim();
    if (nullTokens.has(text) || !PLAIN_NUMBER.test(text)) continue;
    if (Number(text.replaceAll(',', '')) > 100) {
      throw new Error(`${where}: "${text}" is over 100, which no percent is`);
    }
  }
}

/** The most decimal places among the cells: the precision a sum keeps. */
function decimalsOf(cells: (string | undefined)[]): number {
  return Math.max(
    0,
    ...cells.map((cell) => (cell ?? '').trim().split('.')[1]?.length ?? 0),
  );
}

/**
 * A sum at its inputs' precision: 1.3 + 7.9 is 9.2, not the
 * 9.200000000000001 binary floating point makes of it.
 */
function roundTo(value: number, decimals: number): number {
  return Number(value.toFixed(decimals));
}

/** Each metric's figure from one row; one the publisher lacks is left out. */
function figuresOf(
  row: string[],
  columns: MetricColumns[],
  nullTokens: ReadonlySet<string>,
  where: string,
): Map<string, Figure> {
  const out = new Map<string, Figure>();
  for (const c of columns) {
    const figure = figureAt(row, c, nullTokens, where);
    if (figure) out.set(c.metric, figure);
  }
  return out;
}

/** Add one place's figures, refusing a place read twice. */
function addOnce(
  figures: FiguresByFips,
  fips: string,
  byMetric: Map<string, Figure>,
  url: string,
): void {
  if (figures.has(fips)) {
    throw new Error(
      `County statistics: ${url} has more than one row for ${fips}; narrow rowFilter, aggregateFilter or skipRowPattern so each place is read once`,
    );
  }
  figures.set(fips, byMetric);
}

/** Column indexes by header, failing on a renamed column. */
function headerIndex(header: string[], url: string) {
  return (column: string): number => {
    const i = header.indexOf(column);
    if (i < 0) {
      throw new Error(
        `County statistics: ${url} has no column "${column}"; a renamed column must fail here, not yield empty figures`,
      );
    }
    return i;
  };
}

/** Each metric's columns in a table with a header row. */
function metricColumns(
  metrics: StatisticMetricConfig[],
  indexOf: (column: string) => number,
  url: string,
): MetricColumns[] {
  return metrics.map((m) => {
    const values = m.columns ?? (m.column ? [m.column] : []);
    if (values.length === 0) {
      throw new Error(
        `County statistics: ${url} metric ${m.metric} names no column`,
      );
    }
    const margins = m.marginColumns ?? (m.marginColumn ? [m.marginColumn] : []);
    return {
      metric: m.metric,
      values: values.map(indexOf),
      percent: m.unit === 'percent',
      margins: margins.map(indexOf),
    };
  });
}

/**
 * A JSON grid, header row first, as the Census Data API answers: the same
 * table a delimited file holds. A JSON `null` cell reads as empty, which
 * fails as a number unless the layout says otherwise.
 */
export function parseJsonRows(text: string, url: string): string[][] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`County statistics: ${url} did not answer with JSON`);
  }
  if (!Array.isArray(parsed) || !parsed.every((row) => Array.isArray(row))) {
    throw new Error(
      `County statistics: ${url} answered JSON that is not an array of rows`,
    );
  }
  return (parsed as unknown[][]).map((row) =>
    row.map((cell) => (cell === null ? '' : String(cell))),
  );
}

/** The table a source answers with, by its declared format. */
export function rowsOf(
  source: DataSourceConfig,
  text: string,
  url: string,
): string[][] {
  const rows =
    source.bulk?.format === 'json'
      ? parseJsonRows(text, url)
      : parseDelimited(text, source.bulk?.delimiter ?? ',');
  if (rows.length === 0) {
    throw new Error(`County statistics: ${url} returned no rows`);
  }
  return rows;
}

/** A flat file keyed by FIPS columns, with the state's row by filter. */
export function readDelimitedFigures(
  source: DataSourceConfig,
  text: string,
  metrics: StatisticMetricConfig[],
  stateFips: string,
): FiguresByFips {
  return readTableFigures(
    source,
    rowsOf(source, text, source.url),
    metrics,
    stateFips,
  );
}

/** A table keyed by FIPS columns, with the state's row by filter. */
export function readTableFigures(
  source: DataSourceConfig,
  rows: string[][],
  metrics: StatisticMetricConfig[],
  stateFips: string,
  fipsByName: Map<string, string> = new Map(),
): FiguresByFips {
  const cfg = source.bulk?.csv;
  if (!cfg) {
    throw new Error(`County statistics: ${source.url} has no bulk.csv layout`);
  }
  const header = rows[0];
  const indexOf = headerIndex(header, source.url);
  const columns = metricColumns(metrics, indexOf, source.url);
  const nullTokens = new Set(cfg.nullTokens ?? []);
  const placeOf = rowPlace(cfg, indexOf, fipsByName, source.url);
  const toFilter = (f: Record<string, string> | undefined) =>
    Object.entries(f ?? {}).map(([c, v]) => [indexOf(c), v] as const);
  const filters = toFilter(cfg.rowFilter);
  const aggregate = toFilter(cfg.aggregateFilter);
  const matches = (row: string[], f: readonly (readonly [number, string])[]) =>
    f.length > 0 && f.every(([i, v]) => row[i] === v);

  const figures: FiguresByFips = new Map();
  for (const row of rows.slice(1)) {
    if (row.length < header.length) continue;
    if (matches(row, aggregate)) {
      // Another state's total, in a file keyed by FIPS, is skipped.
      if (!placeOf.isStateRow(row, stateFips)) continue;
      const where = `${source.url} state row`;
      const byMetric = figuresOf(row, columns, nullTokens, where);
      addOnce(figures, stateFips, byMetric, source.url);
    } else if (filters.length === 0 || matches(row, filters)) {
      const fips = placeOf.county(row);
      const where = `${source.url} ${fips}`;
      const byMetric = figuresOf(row, columns, nullTokens, where);
      addOnce(figures, fips, byMetric, source.url);
    }
  }
  return figures;
}

/**
 * How a table names its places: FIPS columns, concatenated, or a county
 * column matched by name (`countyColumn`, for a file with no code). A name
 * that matches no county fails: every row the filters keep is meant to be
 * one, and a misspelling must not drop a county without a word.
 */
/** How a table's rows are placed: a county's FIPS, or the state's row. */
interface PlaceReader {
  county: (row: string[]) => string;
  isStateRow: (row: string[], stateFips: string) => boolean;
}

function rowPlace(
  cfg: NonNullable<NonNullable<DataSourceConfig['bulk']>['csv']>,
  indexOf: (column: string) => number,
  fipsByName: Map<string, string>,
  url: string,
): PlaceReader {
  if (cfg.countyColumn && !cfg.fipsColumns) {
    const i = indexOf(cfg.countyColumn);
    return {
      county: (row) => {
        const fips = fipsByName.get(normalizeCountyName(row[i] ?? ''));
        if (!fips) {
          throw new Error(
            `County statistics: ${url} names "${row[i] ?? ''}", which is no county of this state`,
          );
        }
        return fips;
      },
      isStateRow: () => true,
    };
  }
  if (cfg.fipsColumns && !cfg.countyColumn) {
    const indexes = cfg.fipsColumns.map(indexOf);
    const fipsOf = (row: string[]) => indexes.map((i) => row[i]).join('');
    return {
      county: fipsOf,
      isStateRow: (row, stateFips) => fipsOf(row).startsWith(stateFips),
    };
  }
  throw new Error(
    `County statistics: ${url} bulk.csv must name its places by exactly one of fipsColumns and countyColumn`,
  );
}

/**
 * The state's own row, published apart from its counties (`stateRowUrl`):
 * one row, read with the same layout, whose FIPS columns (those it has; a
 * state's answer has no county column) name the state being synced.
 */
export function readStateRow(
  source: DataSourceConfig,
  rows: string[][],
  metrics: StatisticMetricConfig[],
  stateFips: string,
  url: string,
): Map<string, Figure> {
  const cfg = source.bulk?.csv;
  if (!cfg) {
    throw new Error(`County statistics: ${source.url} has no bulk.csv layout`);
  }
  const data = rows.slice(1);
  if (data.length !== 1) {
    throw new Error(
      `County statistics: ${url} should answer with the state's one row, not ${data.length}`,
    );
  }
  const header = rows[0];
  const fips = (cfg.fipsColumns ?? [])
    .filter((c) => header.includes(c))
    .map((c) => data[0][header.indexOf(c)])
    .join('');
  if (fips !== stateFips) {
    throw new Error(
      `County statistics: ${url} answers for "${fips}", not the state being synced (${stateFips})`,
    );
  }
  const columns = metricColumns(metrics, headerIndex(header, url), url);
  return figuresOf(
    data[0],
    columns,
    new Set(cfg.nullTokens ?? []),
    `${url} state row`,
  );
}

/** A pivot sheet keyed by county name, with the state's row by its label. */
export function readSheetFigures(
  source: DataSourceConfig,
  body: Buffer,
  metrics: StatisticMetricConfig[],
  fipsByName: Map<string, string>,
  scope: StatisticsScope,
): FiguresByFips {
  const cfg = source.bulk?.xlsx ?? {};
  return readGridFigures(
    source,
    parseXlsxGrid(body, cfg.sheet ?? 1),
    metrics,
    fipsByName,
    scope,
  );
}

/**
 * A grid's figures, by the sheet layout: an xlsx sheet's cells, or a PDF
 * table's (`format: pdf`, #1489), read the same way.
 */
export function readGridFigures(
  source: DataSourceConfig,
  grid: string[][],
  metrics: StatisticMetricConfig[],
  fipsByName: Map<string, string>,
  scope: StatisticsScope,
): FiguresByFips {
  const cfg = source.bulk?.xlsx ?? {};
  if (cfg.groups) {
    return readGroupedSheet(
      source,
      cfg.groups,
      grid,
      metrics,
      fipsByName,
      scope,
    );
  }
  const labelColumn = cfg.labelColumn ?? 0;
  const skip = cfg.skipRowPattern ? new RegExp(cfg.skipRowPattern) : null;
  const stateLabels = new Set(cfg.excludeLabels ?? []);
  const columns = metrics.map((m) => {
    if (m.valueColumn === undefined) {
      throw new Error(
        `County statistics: ${source.url} metric ${m.metric} names no valueColumn`,
      );
    }
    return {
      metric: m.metric,
      values: [m.valueColumn],
      margins: [],
      percent: m.unit === 'percent',
    };
  });

  const labelOf = labelReader(labelColumn, cfg.labelCleanup);
  const figures: FiguresByFips = new Map();
  for (const row of grid) {
    const label = labelOf(row);
    if (!label || skip?.test(label)) continue;
    const isState = stateLabels.has(label);
    const fips = isState
      ? scope.stateFips
      : fipsByName.get(normalizeCountyName(label));
    if (!fips) continue;
    const where = `${source.url} ${label}`;
    // A county's every cell is a figure. The state's total row may leave a
    // column blank (a Statement of Vote prints the state's percentages on a
    // row of their own), and a blank there is no state figure, not a misread.
    const blanks =
      isState && source.bulk?.format === 'pdf' ? STATE_ROW_BLANK : NONE;
    addOnce(figures, fips, figuresOf(row, columns, blanks, where), source.url);
  }
  return figures;
}

/**
 * A row's label, trimmed, with `labelCleanup` removed first: a Statement of
 * Vote marks some counties with footnote stars ("Alameda *").
 */
function labelReader(
  labelColumn: number,
  cleanup: string | undefined,
): (row: string[]) => string {
  const pattern = cleanup ? new RegExp(cleanup) : null;
  return (row) => {
    const raw = (row[labelColumn] ?? '').trim();
    return (pattern ? raw.replace(pattern, '') : raw).trim();
  };
}

/** A spreadsheet has no no-value tokens: every cell must be a number. */
const NONE: ReadonlySet<string> = new Set();
/** On the state's own row, a blank cell is no figure. */
const STATE_ROW_BLANK: ReadonlySet<string> = new Set(['']);

/** One county's group in a grouped sheet: its own row, then its members. */
interface SheetGroup {
  name: string;
  fips: string;
  row: string[];
  members: { label: string; row: string[] }[];
}

/**
 * A grouped sheet (`xlsx.groups`, #1487): each county's row, then the rows
 * that make it up. A county's name starts a group only when it isn't the
 * current group's own (a city named for its own county), hasn't had a group
 * yet, and the current group is empty or already adds up. A city named for
 * another county arrives while its own county is still short, so it stays
 * there. A misread anywhere fails the sum check in `memberOf`.
 */
function groupsOf(
  grid: string[][],
  labelColumn: number,
  valueColumn: number,
  fipsByName: Map<string, string>,
  stateLabels: Set<string>,
  labelCleanup: string | undefined,
): { state: string[] | null; groups: SheetGroup[] } {
  const value = (row: string[]) =>
    Number((row[valueColumn] ?? '').replaceAll(',', ''));
  const adds = (g: SheetGroup) =>
    g.members.length === 0 ||
    g.members.reduce((sum, m) => sum + value(m.row), 0) === value(g.row);
  let state: string[] | null = null;
  const groups: SheetGroup[] = [];
  const started = new Set<string>();
  const labelOf = labelReader(labelColumn, labelCleanup);
  for (const row of grid) {
    const label = labelOf(row);
    // Titles, notes and blank lines carry no figure.
    if (!label || (row[valueColumn] ?? '').trim() === '') continue;
    if (stateLabels.has(label)) {
      state = row;
      continue;
    }
    const current = groups.at(-1);
    const fips = fipsByName.get(normalizeCountyName(label));
    const startsGroup =
      fips !== undefined &&
      !started.has(fips) &&
      (!current || (label !== current.name && adds(current)));
    if (startsGroup) {
      started.add(fips);
      groups.push({ name: label, fips, row, members: [] });
    } else if (current) {
      current.members.push({ label, row });
    }
  }
  return { state, groups };
}

/** A grouped sheet's figures: each county's total, member and share. */
function readGroupedSheet(
  source: DataSourceConfig,
  groupsCfg: XlsxGroupsConfig,
  grid: string[][],
  metrics: StatisticMetricConfig[],
  fipsByName: Map<string, string>,
  scope: StatisticsScope,
): FiguresByFips {
  const cfg = source.bulk?.xlsx ?? {};
  const valueColumn = metrics[0]?.valueColumn;
  if (
    valueColumn === undefined ||
    metrics.some((m) => m.valueColumn !== valueColumn)
  ) {
    throw new Error(
      `County statistics: ${source.url} grouped sheet metrics must all read one valueColumn`,
    );
  }
  const { state, groups } = groupsOf(
    grid,
    cfg.labelColumn ?? 0,
    valueColumn,
    fipsByName,
    new Set(cfg.excludeLabels ?? []),
    cfg.labelCleanup,
  );
  const consolidated = consolidatedFips(
    source.url,
    groups,
    groupsCfg,
    fipsByName,
  );
  const figures: FiguresByFips = new Map();
  for (const g of groups) {
    const where = `${source.url} ${g.name}`;
    const total = numberAt(g.row[valueColumn], where);
    const member = memberOf(
      g,
      total,
      groupsCfg,
      consolidated,
      valueColumn,
      where,
    );
    const byMetric = new Map<string, Figure>();
    for (const m of metrics) {
      byMetric.set(m.metric, {
        value: groupedValue(m.read, total, member),
        margin: null,
      });
    }
    addOnce(figures, g.fips, byMetric, source.url);
  }
  assertConsolidatedEmpty(source.url, groups, consolidated, groupsCfg);
  if (state) {
    // The state's own row has only a total: its members are the counties.
    const total = numberAt(state[valueColumn], `${source.url} state row`);
    const byMetric = new Map<string, Figure>();
    for (const m of metrics.filter((x) => (x.read ?? 'total') === 'total')) {
      byMetric.set(m.metric, { value: total, margin: null });
    }
    addOnce(figures, scope.stateFips, byMetric, source.url);
  }
  return figures;
}

/**
 * The grouping is real, and the consolidated names are what they claim.
 *
 * A sheet of counties alone (the wrong `sheet`, after a publisher reorders
 * its workbook) groups every county with nothing under it, which
 * `whenNoMembers` would read as wholly unincorporated while every total still
 * reconciles. So at least one county must have rows under it. And each
 * `consolidated` name must resolve, the way county names do, to a county
 * listed with nothing under it: a typo there would otherwise turn a
 * consolidated city-county into one wholly unincorporated, without a word.
 */
function consolidatedFips(
  url: string,
  groups: SheetGroup[],
  cfg: XlsxGroupsConfig,
  fipsByName: Map<string, string>,
): ReadonlySet<string> {
  if (groups.length > 0 && groups.every((g) => g.members.length === 0)) {
    throw new Error(
      `County statistics: ${url} lists no county with rows under it, so it isn't the grouped sheet the config describes; check xlsx.sheet`,
    );
  }
  return new Set(
    (cfg.consolidated ?? []).map((name) => {
      const fips = fipsByName.get(normalizeCountyName(name));
      if (!fips) {
        throw new Error(
          `County statistics: ${url} names "${name}" consolidated, but no county by that name is listed with nothing under it`,
        );
      }
      return fips;
    }),
  );
}

/**
 * Run after every group has summed, so a misread sheet fails as a misread:
 * a consolidated county must be one listed with nothing under it.
 */
function assertConsolidatedEmpty(
  url: string,
  groups: SheetGroup[],
  consolidated: ReadonlySet<string>,
  cfg: XlsxGroupsConfig,
): void {
  for (const g of groups) {
    if (consolidated.has(g.fips) && g.members.length > 0) {
      const name =
        (cfg.consolidated ?? []).find(
          (n) => normalizeCountyName(n) === normalizeCountyName(g.name),
        ) ?? g.name;
      throw new Error(
        `County statistics: ${url} names "${name}" consolidated, but no county by that name is listed with nothing under it`,
      );
    }
  }
}

/**
 * A group's member figure: its member row, after its rows are shown to sum
 * to the county's. A county with nothing under it is all member
 * (`whenNoMembers: total`) unless the config names it consolidated, when it
 * is none. Cities with no member row is a layout the sync won't guess at.
 */
function memberOf(
  g: SheetGroup,
  total: number,
  cfg: XlsxGroupsConfig,
  consolidated: ReadonlySet<string>,
  valueColumn: number,
  where: string,
): number {
  if (g.members.length === 0) {
    if (consolidated.has(g.fips)) return 0;
    if (cfg.whenNoMembers === 'total') return total;
    throw new Error(
      `${where}: no rows under the county, and no whenNoMembers or consolidated entry says what that means`,
    );
  }
  const values = g.members.map((m) =>
    numberAt(m.row[valueColumn], `${where} ${m.label}`),
  );
  const sum = values.reduce((a, b) => a + b, 0);
  if (sum !== total) {
    throw new Error(
      `${where}: its rows sum to ${sum}, not its total ${total}, so the groups were misread`,
    );
  }
  const i = g.members.findIndex((m) => m.label === cfg.memberLabel);
  if (i < 0) {
    throw new Error(`${where}: has rows but no "${cfg.memberLabel}" row`);
  }
  return values[i];
}

/** A grouped metric's value from its county's total and member. */
function groupedValue(
  read: StatisticMetricConfig['read'],
  total: number,
  member: number,
): number {
  if (read === 'member') return member;
  if (read === 'memberShare') {
    return total === 0 ? 0 : roundTo((member / total) * 100, 1);
  }
  return total;
}

/**
 * The counties a source must have: all of them, less those its config says
 * it doesn't report (`notCovered`). Each of those must name a county, and
 * one that turns up in the file is refused by `assertComplete` as a county
 * the source wasn't meant to have: the config has gone stale.
 */
function coveredCounties(
  url: string,
  config: CountyStatisticsConfig,
  counties: Set<string>,
  fipsByName: Map<string, string>,
): Set<string> {
  const covered = new Set(counties);
  for (const { county } of config.notCovered ?? []) {
    const fips = fipsByName.get(normalizeCountyName(county));
    if (!fips) {
      throw new Error(
        `County statistics: ${url} says it doesn't cover "${county}", which is no county of this state`,
      );
    }
    covered.delete(fips);
  }
  return covered;
}

/** Every county, the state where required, and nothing else. */
export function assertComplete(
  url: string,
  figures: FiguresByFips,
  counties: Set<string>,
  stateFips: string,
  { stateRowRequired }: { stateRowRequired: boolean },
): void {
  const missing = [...counties].filter((f) => !figures.has(f));
  if (missing.length > 0) {
    throw new Error(
      `County statistics: ${url} has no row for ${missing.length} count${missing.length === 1 ? 'y' : 'ies'} (${missing.slice(0, 5).join(', ')}); writing none`,
    );
  }
  if (stateRowRequired && !figures.has(stateFips)) {
    throw new Error(
      `County statistics: ${url} has no state row to reconcile its additive figures against; set aggregateFilter or excludeLabels`,
    );
  }
  const strangers = [...figures.keys()].filter(
    (f) => f !== stateFips && !counties.has(f),
  );
  if (strangers.length > 0) {
    throw new Error(
      `County statistics: ${url} has rows for places that aren't this state's counties, or that its notCovered says it doesn't report (${strangers.slice(0, 5).join(', ')}); tighten rowFilter, or update notCovered`,
    );
  }
}

/**
 * A published percent that is one figure over another (`ratioOf`) matches
 * that ratio at every place that has all three, to within its rounding:
 * reading the column beside it, also a percent and also plausible, fails.
 */
export function assertRatios(
  url: string,
  config: CountyStatisticsConfig,
  figures: FiguresByFips,
): void {
  for (const m of config.metrics) {
    if (!m.ratioOf) continue;
    const { numerator, denominator } = m.ratioOf;
    for (const [fips, byMetric] of figures) {
      const value = byMetric.get(m.metric)?.value;
      const top = byMetric.get(numerator)?.value;
      const bottom = byMetric.get(denominator)?.value;
      if (value === undefined || top === undefined || !bottom) continue;
      const ratio = (top / bottom) * 100;
      if (Math.abs(ratio - value) > RATIO_TOLERANCE) {
        throw new Error(
          `County statistics: ${url} ${fips} ${m.metric} is ${value}, but ${numerator} over ${denominator} is ${ratio.toFixed(2)}: the column read isn't the one configured`,
        );
      }
    }
  }
}

/** Percentage points a published ratio may differ from ours: its rounding. */
const RATIO_TOLERANCE = 0.01;

/** An additive metric's counties sum to the state's own row. */
export function assertReconciles(
  url: string,
  metric: string,
  figures: FiguresByFips,
  stateFips: string,
): void {
  let sum = 0;
  let state = 0;
  const unpublished: string[] = [];
  for (const [fips, byMetric] of figures) {
    const figure = byMetric.get(metric);
    if (!figure) unpublished.push(fips);
    else if (fips === stateFips) state = figure.value;
    else sum += figure.value;
  }
  if (unpublished.length > 0) {
    // A no-value code on a total: counties can't be summed against the
    // state when some say nothing, and calling it a misread column would
    // send someone after the wrong problem.
    throw new Error(
      `County statistics: ${url} ${metric} is additive, but the source publishes no figure for ${unpublished.join(', ')}, so it can't be reconciled`,
    );
  }
  if (Math.abs(sum - state) > 1e-6 * Math.max(1, Math.abs(state))) {
    throw new Error(
      `County statistics: ${url} ${metric} does not reconcile: counties sum to ${sum}, the state's row says ${state}. The parse is reading the wrong column, or the metric isn't additive (set additive: false)`,
    );
  }
}

/** One row per place and metric. */
function toRows(
  source: DataSourceConfig,
  config: CountyStatisticsConfig,
  figures: FiguresByFips,
): StatisticRow[] {
  const rows: StatisticRow[] = [];
  for (const [fips, byMetric] of figures) {
    for (const m of config.metrics) {
      const figure = byMetric.get(m.metric);
      if (!figure) continue;
      rows.push({
        fips,
        metric: m.metric,
        vintage: config.vintage,
        asOf: config.asOf,
        value: figure.value,
        marginOfError: figure.margin,
        unit: m.unit,
        sourceId: source.url,
        // configOf has refused a source without one.
        sourceName: source.category ?? source.url,
        sourceUrl: source.url,
      });
    }
  }
  return rows;
}
