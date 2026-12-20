import { Injectable, type OnModuleInit } from '@nestjs/common';
import { DbService } from '@opuspopuli/relationaldb-provider';
import {
  SOURCE_UNAVAILABLE_REASONS,
  type DataSourceConfig,
  type DeclarativeRegionConfig,
  type SourceUnavailableReason,
} from '@opuspopuli/common';
import { RegionCacheService } from './region-cache.service';
import { publicLink } from './region-query.service';
import {
  DataSourceMethod,
  DataSourceStatus,
  type DataSourceGapModel,
  type DataSourceModel,
  type RegionDataSourcesModel,
} from './models/data-sources.model';

/**
 * Where a region's data comes from, when we last read it, and what we
 * can't read (#1600), for the county view and the sources pages.
 *
 * Built from the region's public config and `pipeline_executions`, one row
 * per source read. Status is mapped here to a fixed vocabulary: no upstream
 * error text is read, so none can reach a page.
 */

/** The shortest window a source counts as read in: a week. */
export const READ_WITHIN_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How often a source is scheduled, in days, from its cron: yearly when it
 * names a month, monthly when it names a day of the month, weekly when it
 * names a weekday, otherwise daily (also the default for no cadence, as
 * the scheduler's). Enough to judge "recently", not to schedule.
 */
export function cadenceDays(cron: string | undefined): number {
  const [, , dayOfMonth, month, weekday] = (cron ?? '').trim().split(/\s+/);
  if (month && month !== '*') return 366;
  if (dayOfMonth && dayOfMonth !== '*') return 31;
  if (weekday && weekday !== '*') return 7;
  return 1;
}

/**
 * The data types a county page shows. A county without a source for one
 * gets a NOT_CONFIGURED row, so a missing source never looks like a county
 * with nothing to report. A platform list, not region data.
 */
export const COUNTY_DATA_TYPES = [
  'meetings',
  'representatives',
  'propositions',
  'campaign_finance',
] as const;

/** One source's latest read attempts, keyed by region, URL and type. */
export interface SourceReads {
  lastCheckedAt: Date | null;
  lastReadAt: Date | null;
}

export type ReadsLookup = (url: string, dataType: string) => SourceReads;

/** A pipeline source's latest attempt and success, as the query returns it. */
interface PipelineRead {
  region_id: string;
  url: string;
  data_type: string;
  last_checked: Date | null;
  last_read: Date | null;
}

interface PluginRow {
  name: string;
  displayName: string;
  fipsCode: string | null;
  parentRegionId: string | null;
  config: unknown;
}

const METHODS: Record<string, DataSourceMethod> = {
  api: DataSourceMethod.API,
  html_scrape: DataSourceMethod.WEB_PAGE,
  bulk_download: DataSourceMethod.BULK_FILE,
  pdf: DataSourceMethod.DOCUMENTS,
  pdf_archive: DataSourceMethod.DOCUMENTS,
};

const NO_READS: SourceReads = { lastCheckedAt: null, lastReadAt: null };

/**
 * The key a read is recorded under. API and bulk sources append a label
 * after `#` (`…/events#Board of Supervisors`), and some tables store a URL
 * without its query, so a read matches its source on the URL before any
 * `#` or `?`.
 */
export function readKey(url: string, dataType: string): string {
  return `${url.split('#')[0].split('?')[0]}|${dataType}`;
}

/** A reason from the fixed list, or null for anything else. */
function knownReason(reason: unknown): SourceUnavailableReason | null {
  return (SOURCE_UNAVAILABLE_REASONS as readonly unknown[]).includes(reason)
    ? (reason as SourceUnavailableReason)
    : null;
}

/** Who publishes a source and the page a reader can open. */
function publisherOf(source: DataSourceConfig): {
  name: string;
  url: string | null;
} {
  if (source.publisher?.name && source.publisher.url?.startsWith('https://')) {
    return { name: source.publisher.name, url: source.publisher.url };
  }
  const url = publicLink(source.url);
  return { name: url ? new URL(url).host : source.url, url };
}

function latest(a: Date | null, b: Date | null): Date | null {
  if (!a) return b;
  if (!b) return a;
  return a > b ? a : b;
}

/**
 * READ when read successfully within two of its scheduled intervals, and
 * never less than a week: a source synced monthly isn't stale at day 8.
 */
function statusOf(
  lastReadAt: Date | null,
  now: Date,
  cadence: number,
): DataSourceStatus {
  const windowDays = Math.max(READ_WITHIN_DAYS, 2 * cadence);
  const cutoff = now.getTime() - windowDays * DAY_MS;
  return lastReadAt && lastReadAt.getTime() >= cutoff
    ? DataSourceStatus.READ
    : DataSourceStatus.NOT_READ_RECENTLY;
}

function gapsOf(sources: DataSourceConfig[]): DataSourceGapModel[] {
  return sources.flatMap((source) =>
    (source.gaps ?? []).flatMap((gap) => {
      const reason = knownReason(gap.reason);
      return reason
        ? [{ field: gap.field, reason, checkedOn: gap.checkedOn }]
        : [];
    }),
  );
}

/** One row for a publisher's sources of one type. */
function rowOf(
  sources: DataSourceConfig[],
  reads: ReadsLookup,
  now: Date,
): DataSourceModel {
  const first = sources[0];
  const publisher = publisherOf(first);
  const base = {
    dataType: first.dataType,
    publisherName: publisher.name,
    publisherUrl: publisher.url,
    method: METHODS[first.sourceType ?? 'html_scrape'] ?? null,
    gaps: gapsOf(sources),
  };
  const readable = sources.filter((s) => !s.unavailable);
  if (readable.length === 0) {
    return {
      ...base,
      status: DataSourceStatus.UNAVAILABLE,
      reason: knownReason(first.unavailable?.reason) ?? 'not-found',
      checkedOn: first.unavailable?.checkedOn ?? null,
      lastCheckedAt: null,
      lastReadAt: null,
    };
  }
  const read = readable
    .map((s) => reads(s.url, s.dataType))
    .reduce(
      (acc, r) => ({
        lastCheckedAt: latest(acc.lastCheckedAt, r.lastCheckedAt),
        lastReadAt: latest(acc.lastReadAt, r.lastReadAt),
      }),
      NO_READS,
    );
  const cadence = Math.min(...readable.map((s) => cadenceDays(s.syncCadence)));
  return {
    ...base,
    ...read,
    status: statusOf(read.lastReadAt, now, cadence),
    reason: null,
    checkedOn: null,
  };
}

/**
 * A region's rows: one per data type and publisher, in config order, then
 * a NOT_CONFIGURED row for each expected type the config has no source of.
 */
export function dataSourceRows(
  config: unknown,
  reads: ReadsLookup,
  now: Date,
  expected: readonly string[] = [],
): DataSourceModel[] {
  const sources = (config as DeclarativeRegionConfig | null)?.dataSources ?? [];
  const groups = new Map<string, DataSourceConfig[]>();
  for (const source of sources) {
    const { name, url } = publisherOf(source);
    const key = `${source.dataType}|${name}|${url}`;
    groups.set(key, [...(groups.get(key) ?? []), source]);
  }
  // One type's rows together, in the order the config first names it.
  const typeOrder = [...new Set(sources.map((s) => s.dataType as string))];
  const rows = [...groups.values()]
    .map((group) => rowOf(group, reads, now))
    .sort(
      (a, b) => typeOrder.indexOf(a.dataType) - typeOrder.indexOf(b.dataType),
    );
  const configured = new Set(sources.map((s) => s.dataType as string));
  const missing = expected
    .filter((type) => !configured.has(type))
    .map(
      (dataType): DataSourceModel => ({
        dataType,
        status: DataSourceStatus.NOT_CONFIGURED,
        publisherName: null,
        publisherUrl: null,
        method: null,
        lastCheckedAt: null,
        lastReadAt: null,
        reason: null,
        checkedOn: null,
        gaps: [],
      }),
    );
  return [...rows, ...missing];
}

/** The prefix of every cached data sources answer. */
export const DATA_SOURCES_CACHE = 'data-sources:';

const PLUGIN_SELECT = {
  name: true,
  displayName: true,
  fipsCode: true,
  parentRegionId: true,
  config: true,
} as const;

@Injectable()
export class DataSourcesQueryService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly cache: RegionCacheService,
  ) {}

  /**
   * The region configs are re-read from their files at every boot, and a
   * changed source would otherwise be answered from a cached page for
   * hours. Nothing is served before every module has started.
   */
  async onModuleInit(): Promise<void> {
    await this.invalidate();
  }

  /**
   * Drops every cached answer: after a sync (when a source was read), and
   * when a plugin is enabled or disabled (a county appears or goes).
   */
  invalidate(): Promise<void> {
    return this.cache.invalidateCache(DATA_SOURCES_CACHE);
  }

  /** An enabled county's sources; null for a county that isn't enabled. */
  forCounty(fips: string): Promise<RegionDataSourcesModel | null> {
    return this.cache.cachedQuery(
      `${DATA_SOURCES_CACHE}county:${fips}`,
      async () => {
        const plugin = await this.db.regionPlugin.findFirst({
          where: {
            fipsCode: fips,
            enabled: true,
            parentRegionId: { not: null },
          },
          select: PLUGIN_SELECT,
        });
        if (!plugin) return null;
        const [region] = await this.build([plugin]);
        return region;
      },
    );
  }

  /**
   * Every enabled region with a FIPS code, the state first and then its
   * counties by name. Federal has none and isn't shown (map-first nav).
   */
  index(): Promise<RegionDataSourcesModel[]> {
    return this.cache.cachedQuery(`${DATA_SOURCES_CACHE}index`, async () => {
      const plugins = await this.db.regionPlugin.findMany({
        where: { enabled: true, fipsCode: { not: null } },
        select: PLUGIN_SELECT,
        orderBy: [
          { parentRegionId: { sort: 'asc', nulls: 'first' } },
          { displayName: 'asc' },
        ],
      });
      return this.build(plugins);
    });
  }

  private async build(plugins: PluginRow[]): Promise<RegionDataSourcesModel[]> {
    const reads = await this.readsFor(plugins);
    const now = new Date();
    return plugins.map((plugin) => ({
      regionId: plugin.name,
      regionName: plugin.displayName,
      fips: plugin.fipsCode,
      sources: dataSourceRows(
        plugin.config,
        (url, dataType) =>
          reads.get(`${plugin.name}|${readKey(url, dataType)}`) ?? NO_READS,
        now,
        plugin.parentRegionId ? COUNTY_DATA_TYPES : [],
      ),
    }));
  }

  /**
   * Each source's latest attempt and latest success. Pipeline reads carry
   * their region. The state's figures, thresholds and civics pages are read
   * outside the pipeline and record their own reads, with no region: they
   * are the state's (the plugin with no parent), and record successes only.
   */
  private async readsFor(
    plugins: PluginRow[],
  ): Promise<Map<string, SourceReads>> {
    if (plugins.length === 0) return new Map();
    const regions = plugins.map((p) => p.name);
    const states = plugins.filter((p) => !p.parentRegionId);
    const reads = new Map<string, SourceReads>();
    for (const r of await this.pipelineReads(regions)) {
      addRead(reads, `${r.region_id}|${readKey(r.url, r.data_type)}`, {
        lastCheckedAt: r.last_checked,
        lastReadAt: r.last_read,
      });
    }
    const stateReads = states.length > 0 ? await this.stateTableReads() : [];
    for (const state of states) {
      for (const r of stateReads) {
        if (r.url === REGISTRATION) continue;
        addRead(reads, `${state.name}|${readKey(r.url, r.data_type)}`, {
          lastCheckedAt: r.last_read,
          lastReadAt: r.last_read,
        });
      }
      creditRegistration(reads, state, stateReads);
    }
    return reads;
  }

  /** The state's reads made outside the pipeline, by source and type. */
  private async stateTableReads(): Promise<
    { url: string; data_type: string; last_read: Date | null }[]
  > {
    const rows = await this.db.$queryRaw<
      { url: string; data_type: string; last_read: Date | null }[]
    >`
      SELECT source_url AS url, 'county_statistics' AS data_type,
             max(retrieved_at) AS last_read
        FROM county_statistics GROUP BY source_url
      UNION ALL
      SELECT source_url, 'county_thresholds', max(retrieved_at)
        FROM county_thresholds GROUP BY source_url
      UNION ALL
      SELECT population_source, 'county_thresholds', max(retrieved_at)
        FROM county_thresholds WHERE population_source IS NOT NULL
       GROUP BY population_source
      UNION ALL
      SELECT ${REGISTRATION}, 'county_thresholds', max(retrieved_at)
        FROM county_thresholds WHERE registered_voters IS NOT NULL
      UNION ALL
      SELECT source_url, 'civics', max(checked_at)
        FROM civics_page_extractions GROUP BY source_url
    `;
    return rows ?? [];
  }

  /** Each pipeline source's latest attempt and latest success, in one query. */
  private async pipelineReads(regions: string[]): Promise<PipelineRead[]> {
    const rows = await this.db.$queryRaw<PipelineRead[]>`
      SELECT region_id, split_part(source_url, '#', 1) AS url, data_type,
             max(executed_at) FILTER (WHERE status <> 'running') AS last_checked,
             max(executed_at) FILTER (WHERE success AND status = 'completed') AS last_read
        FROM pipeline_executions
       WHERE region_id = ANY(${regions}::text[])
       GROUP BY region_id, split_part(source_url, '#', 1), data_type
    `;
    return rows ?? [];
  }
}

/**
 * The thresholds sync reads its registration report in the same run as its
 * votes and population, but records only those two URLs. A row with
 * registered voters was read with the report at `retrieved_at`: the state's
 * thresholds source with no read of its own is that report.
 */
const REGISTRATION = '#registration';

function creditRegistration(
  reads: Map<string, SourceReads>,
  state: PluginRow,
  stateReads: { url: string; data_type: string; last_read: Date | null }[],
): void {
  const registration = stateReads.find((r) => r.url === REGISTRATION);
  if (!registration?.last_read) return;
  const sources =
    (state.config as DeclarativeRegionConfig | null)?.dataSources ?? [];
  for (const source of sources) {
    if (source.dataType !== 'county_thresholds') continue;
    const key = `${state.name}|${readKey(source.url, source.dataType)}`;
    if (reads.has(key)) continue;
    addRead(reads, key, {
      lastCheckedAt: registration.last_read,
      lastReadAt: registration.last_read,
    });
  }
}

/**
 * Records a read under its key, keeping the latest of each date: sources
 * that differ only by query (one per election) share a key.
 */
function addRead(
  reads: Map<string, SourceReads>,
  key: string,
  read: SourceReads,
): void {
  const had = reads.get(key) ?? NO_READS;
  reads.set(key, {
    lastCheckedAt: latest(had.lastCheckedAt, read.lastCheckedAt),
    lastReadAt: latest(had.lastReadAt, read.lastReadAt),
  });
}
