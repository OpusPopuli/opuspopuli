import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '@opuspopuli/relationaldb-provider';
import {
  DataType,
  type CountyStatisticsConfig,
  type DataSourceConfig,
  type StatisticMetricConfig,
} from '@opuspopuli/common';
import { parseXlsxGrid } from '@opuspopuli/scraping-pipeline';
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

    const rows: StatisticRow[] = [];
    for (const [i, source] of sources.entries()) {
      const config = configs[i];
      const figures = await this.readFigures(source, fipsByName, scope);
      const reconciled = config.metrics.filter((m) => m.additive !== false);
      assertComplete(source.url, figures, counties, scope.stateFips, {
        stateRowRequired: reconciled.length > 0,
      });
      for (const metric of reconciled) {
        assertReconciles(source.url, metric.metric, figures, scope.stateFips);
      }
      rows.push(...toRows(source, config, figures));
    }
    if (rows.some((r) => r.fips === scope.stateFips)) {
      await this.assertStateLoaded(scope);
    }
    return this.persist(rows);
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
    if (csv && xlsx) {
      throw new Error(
        `${DataType.COUNTY_STATISTICS} source ${source.url} declares both bulk.csv and bulk.xlsx`,
      );
    }
    if (csv) {
      const text = await (await fetchOk(source.url)).text();
      return readDelimitedFigures(source, text, metrics, scope.stateFips);
    }
    if (xlsx) {
      const body = Buffer.from(await (await fetchOk(source.url)).arrayBuffer());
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
  const names = config.metrics.map((m) => m.metric);
  const repeated = names.filter((n, i) => names.indexOf(n) !== i);
  if (repeated.length > 0) {
    throw new Error(
      `County statistics: ${source.url} names ${repeated[0]} more than once`,
    );
  }
  return config;
}

/** `YYYY-MM-DD` naming a day that exists: not Feb 30, which Date rolls on. */
function isCalendarDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const date = new Date(`${day}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(day);
}

/** A plain decimal, thousands commas allowed: not hex, not an exponent. */
const PLAIN_NUMBER = /^-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;

/** A cell as a number, or an error naming where it came from. */
function numberAt(cell: string | undefined, where: string): number {
  const text = (cell ?? '').trim();
  if (!PLAIN_NUMBER.test(text)) {
    throw new Error(`${where}: "${cell ?? ''}" is not a number`);
  }
  return Number(text.replace(/,/g, ''));
}

/** Each metric's figure from one row, by the column positions given. */
function figuresOf(
  row: string[],
  columns: { metric: string; value: number; margin: number }[],
  where: string,
): Map<string, Figure> {
  const out = new Map<string, Figure>();
  for (const c of columns) {
    out.set(c.metric, {
      value: numberAt(row[c.value], `${where} ${c.metric}`),
      margin:
        c.margin >= 0
          ? numberAt(row[c.margin], `${where} ${c.metric} margin`)
          : null,
    });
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

/** A flat file keyed by FIPS columns, with the state's row by filter. */
export function readDelimitedFigures(
  source: DataSourceConfig,
  text: string,
  metrics: StatisticMetricConfig[],
  stateFips: string,
): FiguresByFips {
  const cfg = source.bulk?.csv;
  if (!cfg) {
    throw new Error(`County statistics: ${source.url} has no bulk.csv layout`);
  }
  const rows = parseDelimited(text, source.bulk?.delimiter ?? ',');
  if (rows.length === 0) {
    throw new Error(`County statistics: ${source.url} returned no rows`);
  }
  const header = rows[0];
  const indexOf = headerIndex(header, source.url);
  const columns = metrics.map((m) => {
    if (!m.column) {
      throw new Error(
        `County statistics: ${source.url} metric ${m.metric} names no column`,
      );
    }
    return {
      metric: m.metric,
      value: indexOf(m.column),
      margin: m.marginColumn ? indexOf(m.marginColumn) : -1,
    };
  });
  const fipsIndexes = cfg.fipsColumns.map(indexOf);
  const toFilter = (f: Record<string, string> | undefined) =>
    Object.entries(f ?? {}).map(([c, v]) => [indexOf(c), v] as const);
  const filters = toFilter(cfg.rowFilter);
  const aggregate = toFilter(cfg.aggregateFilter);
  const matches = (row: string[], f: readonly (readonly [number, string])[]) =>
    f.length > 0 && f.every(([i, v]) => row[i] === v);

  const figures: FiguresByFips = new Map();
  for (const row of rows.slice(1)) {
    if (row.length < header.length) continue;
    const fips = fipsIndexes.map((i) => row[i]).join('');
    if (matches(row, aggregate)) {
      if (!fips.startsWith(stateFips)) continue; // another state's total
      const where = `${source.url} state row`;
      addOnce(figures, stateFips, figuresOf(row, columns, where), source.url);
    } else if (filters.length === 0 || matches(row, filters)) {
      const where = `${source.url} ${fips}`;
      addOnce(figures, fips, figuresOf(row, columns, where), source.url);
    }
  }
  return figures;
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
  const grid = parseXlsxGrid(body, cfg.sheet ?? 1);
  const labelColumn = cfg.labelColumn ?? 0;
  const skip = cfg.skipRowPattern ? new RegExp(cfg.skipRowPattern) : null;
  const stateLabels = new Set(cfg.excludeLabels ?? []);
  const columns = metrics.map((m) => {
    if (m.valueColumn === undefined) {
      throw new Error(
        `County statistics: ${source.url} metric ${m.metric} names no valueColumn`,
      );
    }
    return { metric: m.metric, value: m.valueColumn, margin: -1 };
  });

  const figures: FiguresByFips = new Map();
  for (const row of grid) {
    const label = (row[labelColumn] ?? '').trim();
    if (!label || skip?.test(label)) continue;
    const fips = stateLabels.has(label)
      ? scope.stateFips
      : fipsByName.get(normalizeCountyName(label));
    if (!fips) continue;
    const where = `${source.url} ${label}`;
    addOnce(figures, fips, figuresOf(row, columns, where), source.url);
  }
  return figures;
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
      `County statistics: ${url} has rows for places that aren't this state's counties (${strangers.slice(0, 5).join(', ')}); tighten rowFilter`,
    );
  }
}

/** An additive metric's counties sum to the state's own row. */
export function assertReconciles(
  url: string,
  metric: string,
  figures: FiguresByFips,
  stateFips: string,
): void {
  let sum = 0;
  let state = 0;
  for (const [fips, byMetric] of figures) {
    const value = byMetric.get(metric)?.value ?? 0;
    if (fips === stateFips) state = value;
    else sum += value;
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
