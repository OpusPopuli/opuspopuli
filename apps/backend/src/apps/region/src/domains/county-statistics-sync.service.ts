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
  asOf: Date;
  value: number;
  marginOfError: number | null;
  unit: string;
  sourceId: string;
  sourceName: string;
  sourceUrl: string;
}

/**
 * County figures from a region's configured sources (#1485, plan §5.1): one
 * generic handler, so a new figure is a `statistics.metrics` entry in the
 * region's config, never a column, a branch here and a GraphQL field.
 *
 * Read the way county thresholds are (#1107): a `bulk.csv` file keyed by
 * FIPS, or a `bulk.xlsx` pivot keyed by county name, each with the state's
 * own row identified (`aggregateFilter`, `excludeLabels`). An additive
 * metric's counties must sum to that row, which is what proves the parse read
 * the right column; a median or a rate doesn't add up and isn't summed.
 *
 * All or nothing: every county and the state, for every metric of every
 * source, in one transaction, or none. A county missing from a file renders
 * as an absent figure that looks like data, which is worse than an obvious
 * failure.
 */
@Injectable()
export class CountyStatisticsSyncService {
  private readonly logger = new Logger(CountyStatisticsSyncService.name);

  constructor(private readonly db: DbService) {}

  async sync(
    sources: DataSourceConfig[],
    scope: StatisticsScope,
  ): Promise<{ created: number; updated: number; skipped: number }> {
    const fipsByName = await countyFipsByName(this.db, scope.stateCode);
    const counties = new Set(fipsByName.values());
    if (counties.size === 0) {
      throw new Error(
        `County statistics: no counties loaded for ${scope.stateCode}; load boundaries first`,
      );
    }

    const rows: StatisticRow[] = [];
    for (const source of sources) {
      const config = source.statistics;
      if (!config) {
        throw new Error(
          `${DataType.COUNTY_STATISTICS} source ${source.url} has no statistics block`,
        );
      }
      const figures = await this.readFigures(source, fipsByName, scope);
      assertComplete(source.url, figures, counties, scope.stateFips);
      for (const metric of config.metrics) {
        if (metric.additive !== false) {
          assertReconciles(source.url, metric.metric, figures, scope.stateFips);
        }
      }
      rows.push(...toRows(source, config, figures));
    }
    return this.persist(rows);
  }

  /** The source's figures, by the layout its `bulk` block declares. */
  private async readFigures(
    source: DataSourceConfig,
    fipsByName: Map<string, string>,
    scope: StatisticsScope,
  ): Promise<FiguresByFips> {
    const metrics = source.statistics?.metrics ?? [];
    if (source.bulk?.csv) {
      const text = await (await fetchOk(source.url)).text();
      return readDelimitedFigures(source, text, metrics, scope.stateFips);
    }
    if (source.bulk?.xlsx) {
      const body = Buffer.from(await (await fetchOk(source.url)).arrayBuffer());
      return readSheetFigures(source, body, metrics, fipsByName, scope);
    }
    throw new Error(
      `${DataType.COUNTY_STATISTICS} source ${source.url} has neither bulk.csv nor bulk.xlsx`,
    );
  }

  /** Upsert every row, in one transaction. */
  private async persist(
    rows: StatisticRow[],
  ): Promise<{ created: number; updated: number; skipped: number }> {
    const retrievedAt = new Date();
    let created = 0;
    let updated = 0;
    await this.db.$transaction(async (tx) => {
      for (const row of rows) {
        const key = {
          fips: row.fips,
          metric: row.metric,
          vintage: row.vintage,
        };
        const existing = await tx.countyStatistic.findUnique({
          where: { fips_metric_vintage: key },
          select: { fips: true },
        });
        const data = { ...row, retrievedAt };
        await tx.countyStatistic.upsert({
          where: { fips_metric_vintage: key },
          create: data,
          update: data,
        });
        if (existing) updated++;
        else created++;
      }
    });
    this.logger.log(
      `County statistics: ${rows.length} row(s), ${created} new, ${updated} updated`,
    );
    return { created, updated, skipped: 0 };
  }
}

async function fetchOk(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `Fetching ${url} failed: HTTP ${response.status} ${response.statusText}`,
    );
  }
  return response;
}

/** A cell as a number, or an error naming where it came from. */
function numberAt(cell: string | undefined, where: string): number {
  const value = Number((cell ?? '').replace(/,/g, ''));
  if (cell === undefined || cell.trim() === '' || !Number.isFinite(value)) {
    throw new Error(`${where}: "${cell ?? ''}" is not a number`);
  }
  return value;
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

/** A flat file keyed by FIPS columns, with the state's row by filter. */
export function readDelimitedFigures(
  source: DataSourceConfig,
  text: string,
  metrics: StatisticMetricConfig[],
  stateFips: string,
): FiguresByFips {
  const cfg = source.bulk?.csv;
  const rows = parseDelimited(text, source.bulk?.delimiter ?? ',');
  if (!cfg || rows.length === 0) {
    throw new Error(`County statistics: ${source.url} returned no rows`);
  }
  const header = rows[0];
  const indexOf = (column: string): number => {
    const i = header.indexOf(column);
    if (i < 0) {
      throw new Error(
        `County statistics: ${source.url} has no column "${column}"; a renamed column must fail here, not yield empty figures`,
      );
    }
    return i;
  };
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
  const filters = Object.entries(cfg.rowFilter ?? {}).map(
    ([c, v]) => [indexOf(c), v] as const,
  );
  const aggregate = Object.entries(cfg.aggregateFilter ?? {}).map(
    ([c, v]) => [indexOf(c), v] as const,
  );
  const matches = (row: string[], f: readonly (readonly [number, string])[]) =>
    f.length > 0 && f.every(([i, v]) => row[i] === v);

  const figures: FiguresByFips = new Map();
  for (const row of rows.slice(1)) {
    if (row.length < header.length) continue;
    if (matches(row, aggregate)) {
      figures.set(
        stateFips,
        figuresOf(row, columns, `${source.url} state row`),
      );
    } else if (filters.length === 0 || matches(row, filters)) {
      const fips = fipsIndexes.map((i) => row[i]).join('');
      figures.set(fips, figuresOf(row, columns, `${source.url} ${fips}`));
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
    if (stateLabels.has(label)) {
      figures.set(
        scope.stateFips,
        figuresOf(row, columns, `${source.url} ${label}`),
      );
      continue;
    }
    const fips = fipsByName.get(normalizeCountyName(label));
    if (!fips) continue;
    figures.set(fips, figuresOf(row, columns, `${source.url} ${label}`));
  }
  return figures;
}

/** Every county and the state, and nothing else. */
export function assertComplete(
  url: string,
  figures: FiguresByFips,
  counties: Set<string>,
  stateFips: string,
): void {
  const missing = [...counties].filter((f) => !figures.has(f));
  if (missing.length > 0) {
    throw new Error(
      `County statistics: ${url} has no row for ${missing.length} count${missing.length === 1 ? 'y' : 'ies'} (${missing.slice(0, 5).join(', ')}); writing none`,
    );
  }
  if (!figures.has(stateFips)) {
    throw new Error(
      `County statistics: ${url} has no state row; set aggregateFilter or excludeLabels so it can be read and reconciled`,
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
  const units = new Map(config.metrics.map((m) => [m.metric, m.unit]));
  const asOf = new Date(`${config.asOf}T00:00:00.000Z`);
  if (Number.isNaN(asOf.getTime())) {
    throw new Error(
      `County statistics: ${source.url} asOf "${config.asOf}" is not a YYYY-MM-DD day`,
    );
  }
  const rows: StatisticRow[] = [];
  for (const [fips, byMetric] of figures) {
    for (const [metric, figure] of byMetric) {
      rows.push({
        fips,
        metric,
        vintage: config.vintage,
        asOf,
        value: figure.value,
        marginOfError: figure.margin,
        unit: units.get(metric) ?? 'count',
        sourceId: source.url,
        sourceName: source.category ?? source.url,
        sourceUrl: source.url,
      });
    }
  }
  return rows;
}
