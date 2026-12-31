/**
 * Declarative Region Plugin
 *
 * Bridges a DeclarativeRegionConfig to the IRegionPlugin interface.
 * Instead of custom scraper code, this plugin delegates all data fetching
 * to the ScrapingPipelineService, which uses AI-derived manifests.
 *
 * Region developers describe data sources and content goals in JSON config.
 * The pipeline handles structural analysis, extraction, and domain mapping.
 */

import { Logger } from "@nestjs/common";
import { BaseRegionPlugin } from "../base/base-plugin.js";
import type {
  ArchiveIngestOptions,
  PipelineExecuteOptions,
  DataType,
  RegionInfo,
  Proposition,
  ElectionDate,
  Meeting,
  Representative,
  CampaignFinanceResult,
  MinutesWithActions,
  Bill,
  DeclarativeRegionConfig,
  DataSourceConfig,
  ExtractionResult,
  BoundarySourcesConfig,
  BatchCallback,
  PubinfoRow,
  UnavailableDataType,
} from "@opuspopuli/common";
// Value import, so it cannot join the `import type` block above.
import {
  createBulkDownloadScope,
  isReadableSource,
  sortCampaignFinanceItems,
} from "@opuspopuli/common";
import { reportSourceFailure, withoutQueryStrings } from "./source-failures.js";

/**
 * Interface for the pipeline service dependency.
 * Decoupled from the concrete class to avoid hard dependency on scraping-pipeline.
 */
export interface IPipelineService {
  execute<T>(
    source: DataSourceConfig,
    regionId: string,
    onBatch?: BatchCallback<T>,
    pipelineJobId?: string,
    options?: PipelineExecuteOptions,
  ): Promise<ExtractionResult<T>>;
  invalidateManifest(regionId: string, sourceUrl: string): Promise<number>;
}

export class DeclarativeRegionPlugin extends BaseRegionPlugin {
  protected override readonly logger: Logger;
  private regionConfig: DeclarativeRegionConfig;
  private pipeline: IPipelineService;

  constructor(config: DeclarativeRegionConfig, pipeline: IPipelineService) {
    super(config.regionId);
    this.regionConfig = config;
    this.pipeline = pipeline;
    this.logger = new Logger(`DeclarativePlugin:${config.regionId}`);
  }

  getName(): string {
    return this.regionConfig.regionId;
  }

  getVersion(): string {
    return "1.0.0-declarative";
  }

  /**
   * Surface the optional boundarySources block from the region config. The
   * consumer's BoundaryLoaderService reads this to know which TIGER and
   * ArcGIS FeatureServer layers to ingest. Plugins backing regions without
   * boundary data simply have no `boundarySources` in their JSON, and we
   * return undefined per the IRegionPlugin contract. See opuspopuli#804.
   */
  getBoundarySources(): BoundarySourcesConfig | undefined {
    return this.regionConfig.boundarySources;
  }

  /** The config's declared fetch rate, for every host its sources name (S1). */
  getRateLimit(): { requestsPerSecond: number; burstSize: number } | undefined {
    return this.regionConfig.rateLimit;
  }

  getRegionInfo(): RegionInfo {
    return {
      id: this.regionConfig.regionId,
      name: this.regionConfig.regionName,
      description: this.regionConfig.description,
      timezone: this.regionConfig.timezone,
      dataSourceUrls: this.regionConfig.dataSources.map((ds) => ds.url),
      stateCode: this.regionConfig.stateCode,
      fipsCode: this.regionConfig.fipsCode,
    };
  }

  getSupportedDataTypes(): DataType[] {
    const types = new Set(this.readableSources().map((ds) => ds.dataType));
    return [...types];
  }

  /** The sources a sync may fetch, optionally of one data type. */
  getDataSources(dataType?: DataType): DataSourceConfig[] {
    const readable = this.readableSources();
    return dataType
      ? readable.filter((ds) => ds.dataType === dataType)
      : readable;
  }

  /**
   * The types with sources but no readable one (#1600), each with the first
   * declared source's reason, so a sync can say why it read nothing.
   */
  getUnavailableDataTypes(): UnavailableDataType[] {
    const readable = new Set(this.getSupportedDataTypes());
    const out = new Map<DataType, UnavailableDataType>();
    for (const { dataType, unavailable } of this.regionConfig.dataSources) {
      if (unavailable && !readable.has(dataType) && !out.has(dataType)) {
        out.set(dataType, { dataType, reason: unavailable.reason });
      }
    }
    return [...out.values()];
  }

  /**
   * Every configured source except those declared unavailable (#1600). A
   * declared source stays in the config so the page can say what is
   * missing, where we tried and why; a sync must not fetch it.
   */
  private readableSources(): DataSourceConfig[] {
    return this.regionConfig.dataSources.filter(isReadableSource);
  }

  async fetchPropositions(pipelineJobId?: string): Promise<Proposition[]> {
    return this.fetchByDataType<Proposition>(
      "propositions",
      undefined,
      undefined,
      pipelineJobId,
    );
  }

  /** The election calendar (#1496), through the pipeline like any page source. */
  async fetchElectionDates(pipelineJobId?: string): Promise<ElectionDate[]> {
    return this.fetchByDataType<ElectionDate>(
      "election_dates",
      undefined,
      undefined,
      pipelineJobId,
    );
  }

  async fetchMeetings(pipelineJobId?: string): Promise<Meeting[]> {
    // Filter out `pdf_archive` sources — those emit Minutes documents
    // and are handled by `fetchMeetingMinutes` instead. Mixing them
    // here would type-pollute the Meeting[] return.
    return this.fetchByDataType<Meeting>(
      "meetings",
      undefined,
      (s) => s.sourceType !== "pdf_archive",
      pipelineJobId,
    );
  }

  async fetchRepresentatives(limit?: number): Promise<Representative[]> {
    // Multi-source dataType: scraped HTML rosters often don't carry the
    // chamber identifier explicitly (Assembly/Senate). The chamber lives
    // on the data source's `category` field — stamp it onto each rep at
    // extraction time so persistence sees `chamber` populated. Single
    // place that knows source attribution; the previous fallback in
    // RegionSyncService relied on `instanceof DeclarativeRegionPlugin`
    // which silently fails across worker bundles.
    const sources = this.readableSources().filter(
      (ds) => ds.dataType === "representatives",
    );
    if (sources.length === 0) {
      this.logger.warn(
        `No data sources configured for representatives in ${this.regionConfig.regionId}`,
      );
      return [];
    }

    // Per-source error isolation (#801): a single failing source must not
    // abort the whole sync. Multi-source regions like California (Senate +
    // Assembly) previously had Senate land successfully on first sync and
    // Assembly silently never recover after a transient fetch failure,
    // because any thrown error in the loop discarded `allReps` and the
    // persistence layer never ran. We now wrap each iteration in try/catch,
    // log per-source failures at WARN, and return whatever did succeed so
    // partial progress persists.
    const allReps: Representative[] = [];
    let succeededSources = 0;
    let failedSources = 0;
    for (const source of sources) {
      try {
        // PER SOURCE, deliberately (#1387). Assembly and Senate are separate
        // sources, so a sync-wide cap would leave one chamber unexercised on a
        // smoke test; `limit` of 5 means up to 5 per chamber.
        const { items, changed } = await this.fetchSource<Representative>(
          source,
          "representatives",
          undefined,
          undefined,
          limit ? { maxItems: limit } : undefined,
        );
        if (source.category) {
          for (const rep of items) {
            if (!rep.chamber) rep.chamber = source.category;
          }
        }
        allReps.push(...items);
        if (changed) failedSources++;
        else succeededSources++;
      } catch (err) {
        failedSources++;
        this.recordSourceFailure("representatives", source, err);
      }
    }

    const suffix =
      failedSources > 0
        ? ` (${failedSources} source(s) failed — see prior WARN)`
        : "";
    this.logger.log(
      `Fetched ${allReps.length} representatives items from ${succeededSources}/${sources.length} source(s)${suffix}`,
    );
    return allReps;
  }

  /**
   * Bills from a legislature website. Bulk bills sources are not pages, so
   * they are left to {@link fetchBillsBulk}.
   */
  async fetchBills(): Promise<Bill[]> {
    return this.fetchByDataType<Bill>(
      "bills",
      undefined,
      (s) => s.sourceType !== "bulk_download",
    );
  }

  /**
   * A legislature's published database export, one table per source
   * (`bills-phase-b.md`, D9). Every table reads the same download.
   */
  async fetchBillsBulk(
    onBatch: BatchCallback<PubinfoRow>,
    pipelineJobId?: string,
  ): Promise<void> {
    await this.fetchByDataType<PubinfoRow>(
      "bills",
      onBatch,
      (s) => s.sourceType === "bulk_download",
      pipelineJobId,
    );
  }

  /**
   * Fetch meeting-minutes / journal documents from `pdf_archive`
   * sources under the `meetings` dataType. The pipeline's
   * `MinutesIngestHandler` walks each source's listing page, fetches
   * per-day PDFs, and returns one MinutesWithActions per document
   * with empty actions (V1) — the backend's
   * LegislativeActionLinkerService mines the stored rawText
   * post-sync to produce action records. Issue #665.
   */
  async fetchMeetingMinutes(
    options?: ArchiveIngestOptions,
  ): Promise<MinutesWithActions[]> {
    return this.fetchByDataType<MinutesWithActions>(
      "meetings",
      undefined,
      (s) => s.sourceType === "pdf_archive",
      undefined,
      options,
    );
  }

  async fetchCampaignFinance(
    onBatch?: BatchCallback<Record<string, unknown>>,
    pipelineJobId?: string,
  ): Promise<CampaignFinanceResult> {
    // All campaign finance sources are fetched as a flat array,
    // then routed by the domain mapper based on category.
    const allItems = await this.fetchByDataType<Record<string, unknown>>(
      "campaign_finance",
      onBatch,
      undefined,
      pipelineJobId,
    );

    // The domain mapper already routes by category, but items come back as a
    // mixed bag. The field-presence rules that separate them live in
    // @opuspopuli/common — the backend sync service sorts the same stream and
    // needs the identical rules, and two copies had to be edited in lockstep
    // (#992).
    return sortCampaignFinanceItems(allItems);
  }

  override async healthCheck() {
    const readable = this.readableSources().length;
    const declared = this.regionConfig.dataSources.length - readable;
    return {
      healthy: this.initialized,
      message: this.initialized
        ? `Declarative plugin operational — ${readable} data sources readable, ${declared} declared unavailable`
        : "Plugin not initialized",
      lastCheck: new Date(),
      metadata: {
        regionId: this.regionConfig.regionId,
        dataSourceCount: readable,
        unavailableSourceCount: declared,
        supportedTypes: this.getSupportedDataTypes(),
      },
    };
  }

  /**
   * Fetch all data sources matching a data type and concatenate results.
   * When onBatch is provided, bulk_download sources stream batches via callback
   * instead of accumulating all items in memory.
   *
   * `sourceFilter` further narrows the matched sources by sourceType
   * (used to partition `meetings` between scheduled-meeting sources
   * and `pdf_archive` minutes sources without inventing a second
   * dataType).
   */
  private async fetchByDataType<T>(
    dataType: string,
    onBatch?: BatchCallback<T>,
    sourceFilter?: (source: DataSourceConfig) => boolean,
    pipelineJobId?: string,
    options?: ArchiveIngestOptions,
  ): Promise<T[]> {
    const sources = this.readableSources().filter(
      (ds) =>
        ds.dataType === dataType && (sourceFilter ? sourceFilter(ds) : true),
    );

    if (sources.length === 0) {
      this.logger.warn(
        `No data sources configured for ${dataType} in ${this.regionConfig.regionId}`,
      );
      return [];
    }

    // Per-source error isolation (#801): mirror the pattern from
    // fetchRepresentatives. A single source failing must not discard the
    // items accumulated from previous sources. Without this, one bad bill /
    // proposition / meeting source aborts the whole batch and the persistence
    // layer never sees the successes.
    const allItems: T[] = [];
    let batchedItemCount = 0;
    let succeededSources = 0;
    let failedSources = 0;

    // Sources reading the same bulk export share one download of it, so
    // they read one version (`campaign-finance-phase-b.md`, D4).
    const bulkDownloads = createBulkDownloadScope();
    const sourceOptions: PipelineExecuteOptions = { ...options, bulkDownloads };
    try {
      for (const source of sources) {
        try {
          const { items, batched, changed } = await this.fetchSource<T>(
            source,
            dataType,
            onBatch,
            pipelineJobId,
            sourceOptions,
          );
          allItems.push(...items);
          batchedItemCount += batched;
          if (changed) failedSources++;
          else succeededSources++;
        } catch (err) {
          failedSources++;
          this.recordSourceFailure(dataType, source, err);
        }
      }
    } finally {
      await bulkDownloads.close();
    }

    const totalCount = allItems.length + batchedItemCount;
    const suffix =
      failedSources > 0
        ? ` (${failedSources} source(s) failed — see prior WARN)`
        : "";
    this.logger.log(
      `Fetched ${totalCount} ${dataType} items from ${succeededSources}/${sources.length} source(s)${suffix}`,
    );
    return allItems;
  }

  /**
   * One source through the pipeline. Throws on failure — the callers' per-
   * source isolation (#801) depends on it: this used to catch every error and
   * return no items, so a source that failed outright was counted as
   * SUCCEEDED. On 2026-10-27 the Senate roster failed every attempt and the
   * sync logged "Fetched 80 representatives items from 2/2 source(s)".
   * A pipeline that returns its failure instead of throwing it (the API
   * handler does) is a failure too (#1595).
   */
  private async fetchSource<T>(
    source: DataSourceConfig,
    dataType: string,
    onBatch?: BatchCallback<T>,
    pipelineJobId?: string,
    options?: PipelineExecuteOptions,
  ): Promise<{ items: T[]; batched: number; changed: boolean }> {
    const category = source.category ? " (" + source.category + ")" : "";
    this.logger.log(`Fetching ${dataType} from ${source.url}` + category);

    const useBatch =
      onBatch &&
      (source.sourceType === "bulk_download" || source.sourceType === "api");
    const result = await this.pipeline.execute<T>(
      {
        ...source,
        timezone: source.timezone ?? this.regionConfig.timezone,
      },
      this.regionConfig.regionId,
      useBatch ? onBatch : undefined,
      pipelineJobId,
      options,
    );

    this.logResultDiagnostics(source.url, result);
    if (isUnreadable(result)) {
      // Errors and nothing to show for them: the source could not be read
      // (#1595). A page that loads and holds no items has no errors; a page
      // where some items fail validation still returns the rest.
      throw new Error(result.errors.join("; "));
    }
    // Read, but its detail pages gave nothing any declared selector expects:
    // the site changed (#1642). Reported so the job says so, and the rows
    // still returned — the roster itself was read.
    const changed = result.selectorFailures?.find(
      (f) => f.kind === "detail_plan_miss",
    );
    if (changed) {
      this.recordSourceFailure(dataType, source, new Error(changed.message));
    }
    const read = { changed: changed !== undefined };

    if (useBatch) {
      return { items: [], batched: result.itemCount ?? 0, ...read };
    }
    return { items: result.items, batched: 0, ...read };
  }

  /**
   * A source that failed: WARN, then report it to the running sync so it
   * reaches the job's errors rather than only the log (#1595). The callers
   * carry on with the remaining sources (#801).
   */
  private recordSourceFailure(
    dataType: string,
    source: DataSourceConfig,
    err: unknown,
  ): void {
    const message = err instanceof Error ? err.message : String(err);
    this.logger.warn(
      `${dataType} source ${withoutQueryStrings(source.url)} (category=${source.category ?? "none"}) failed: ${withoutQueryStrings(message)}. ` +
        "Continuing with remaining sources; successful items will still be persisted. See #801.",
    );
    reportSourceFailure({ dataType, url: source.url, message });
  }

  private logResultDiagnostics<T>(
    url: string,
    result: ExtractionResult<T>,
  ): void {
    if (result.warnings.length > 0) {
      this.logger.warn(`Warnings from ${url}: ${result.warnings.join(", ")}`);
    }
    if (result.errors.length > 0) {
      this.logger.error(`Errors from ${url}: ${result.errors.join(", ")}`);
    }
  }
}

/** Errors, and no items in hand or streamed: the source was not read. */
function isUnreadable<T>(result: ExtractionResult<T>): boolean {
  return (
    result.errors.length > 0 &&
    result.items.length === 0 &&
    (result.itemCount ?? 0) === 0
  );
}
