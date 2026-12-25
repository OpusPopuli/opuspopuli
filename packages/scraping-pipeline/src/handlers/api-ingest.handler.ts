/**
 * API Ingest Handler
 *
 * Makes paginated REST API requests, extracts items from JSON responses,
 * and maps to domain types. No AI analysis needed — the response structure
 * is defined declaratively in the config.
 *
 * Supports pagination strategies: offset, cursor, page.
 * API keys are resolved from environment variables at runtime.
 */

import { Injectable, Logger } from "@nestjs/common";
import type {
  ApiSourceConfig,
  DataSourceConfig,
  ExtractionResult,
} from "@opuspopuli/common";
import { DomainMapperService } from "../mapping/domain-mapper.service.js";
import {
  resolveCompositeTemplate,
  zonedWallClockToISO,
} from "../extraction/composite-template.js";
import {
  ExecutionTrackerService,
  type ExecutionSession,
} from "../pipeline/execution-tracker.service.js";
import {
  inferSourceSystem,
  buildFailureResult,
  mapAndReturn,
  mapBatchItems,
  sessionSourceKey,
} from "./handler-utils.js";
import {
  deleteNestedValue,
  setNestedValue,
} from "../extraction/nested-path.js";
import {
  applyExclusions,
  compileExclusions,
  resolveCalendarPlaceholders,
} from "./api-source-rules.js";

/** Maximum pages to fetch in a single pipeline run (safety limit) */
const MAX_PAGES = 10;

/** Request timeout in milliseconds (FEC API can take 1-40s per page) */
const REQUEST_TIMEOUT_MS = 120_000;

/** Delay between paginated requests in milliseconds */
const PAGE_DELAY_MS = 250;

/**
 * Stamp each item with the run that produced it (#1280).
 *
 * Always applied, null included: an omitted key leaves whatever the previous
 * run wrote, so a row rewritten by an untracked run would keep pointing at the
 * last tracked one — a stale reference that reads as current.
 */
function stampRun<T>(items: T[], executionId: string | null): T[] {
  return items.map((item) =>
    item && typeof item === "object"
      ? { ...item, pipelineExecutionId: executionId }
      : item,
  );
}

@Injectable()
export class ApiIngestHandler {
  private readonly logger = new Logger(ApiIngestHandler.name);

  constructor(
    private readonly mapper: DomainMapperService,
    private readonly executionTracker: ExecutionTrackerService | null = null,
    /**
     * Waits for the target host under the shared per-host rate limit (S1).
     * This handler streams with its own `fetch`, so without it the FEC API —
     * config 0.25 rps, quota ~0.28 — was paced only by the 250ms page gap,
     * about 4 rps. Optional: left unbound, pacing is as before.
     */
    private readonly hostSlot: ((url: string) => Promise<void>) | null = null,
  ) {}

  async execute<T>(
    source: DataSourceConfig,
    regionId: string,
    onBatch?: (items: T[]) => Promise<void>,
    pipelineJobId?: string,
  ): Promise<ExtractionResult<T>> {
    const pipelineStart = Date.now();
    const api = source.api!;
    const warnings: string[] = [];
    const errors: string[] = [];
    const sourceSystem = inferSourceSystem(source);

    // Opened before the branch: accumulation mode is a real run and recorded
    // nothing at all until #1280, which is part of why bills — fetched
    // without an onBatch — had no executions on record.
    const session: ExecutionSession =
      await ExecutionTrackerService.beginSession(
        this.executionTracker,
        pipelineJobId,
        {
          regionId,
          // Unique per source, not per URL — two API sources pointed at one
          // endpoint would otherwise share an execution row and the second
          // would skip its stream (#984).
          sourceUrl: sessionSourceKey(source),
          dataType: source.dataType,
        },
      );

    try {
      const apiKey = this.resolveApiKey(api);
      // Compiled and resolved inside the try: an invalid pattern or a missing
      // timezone fails this source with its message, not the whole sync.
      const exclusions = compileExclusions(api.excludeRecords);
      const { baseUrl, requestApi } = this.resolveRequest(source.url, api);
      let excludedTotal = 0;

      if (onBatch) {
        // Streaming mode: map and flush each page via callback.
        let totalItems = 0;
        let streamSuccess = false;

        try {
          await this.fetchAllPages(
            baseUrl,
            requestApi,
            apiKey,
            warnings,
            async (fetchedPageItems, pageIndex) => {
              const { kept: rawPageItems, excluded } = applyExclusions(
                fetchedPageItems,
                exclusions,
              );
              excludedTotal += excluded;
              // Apply per-page transformations before domain mapping.
              for (const item of rawPageItems) {
                this.applyFieldTransforms(item, api, warnings);
              }
              if (sourceSystem) {
                for (const item of rawPageItems) {
                  if (!item["sourceSystem"])
                    item["sourceSystem"] = sourceSystem;
                }
              }

              const items = mapBatchItems<T>(
                rawPageItems,
                source,
                this.mapper,
                warnings,
              );

              if (items.length === 0) return;

              if (session.appliedBatches.has(pageIndex)) {
                this.logger.debug(
                  `Skipping already-applied page ${pageIndex} for ${source.url}`,
                );
                return;
              }

              // onBatch (upsert) runs before recordBatch intentionally:
              // if recordBatch fails transiently, the upsert is idempotent
              // and the batch will be re-applied on retry — acceptable.
              // Stamped here rather than in the pipeline's trackRun: api
              // ingestion opens its own session and never returns these
              // items, so they reach persistence only through this callback
              // (#1280).
              await onBatch(stampRun(items, session.executionId));
              totalItems += items.length;

              await session.recordBatch(pageIndex, items.length);
            },
          );
          streamSuccess = true;
        } finally {
          await session.finalize(streamSuccess, {
            itemsExtracted: totalItems,
            itemsFailed: 0,
            extractionTimeMs: Date.now() - pipelineStart,
          });
        }

        this.reportExclusions(excludedTotal, warnings);
        this.logger.log(`Streamed ${totalItems} items from API ${source.url}`);

        return {
          items: [],
          manifestVersion: 0,
          success: totalItems > 0,
          warnings,
          errors,
          extractionTimeMs: Date.now() - pipelineStart,
          itemCount: totalItems,
        };
      }

      // Non-streaming (accumulation) mode — original behavior preserved.
      const fetchedItems = await this.fetchAllPages(
        baseUrl,
        requestApi,
        apiKey,
        warnings,
      );
      const { kept: allItems, excluded } = applyExclusions(
        fetchedItems,
        exclusions,
      );
      excludedTotal += excluded;
      this.reportExclusions(excludedTotal, warnings);

      this.logger.log(
        `Fetched ${allItems.length} items from API ${source.url}`,
      );

      for (const item of allItems) {
        this.applyFieldTransforms(item, api, warnings);
      }

      if (sourceSystem) {
        for (const item of allItems) {
          if (!item["sourceSystem"]) {
            item["sourceSystem"] = sourceSystem;
          }
        }
      }

      const mapped = mapAndReturn<T>(
        allItems,
        warnings,
        errors,
        source,
        this.mapper,
        pipelineStart,
      );

      await session.finalize(mapped.success, {
        itemsExtracted: mapped.items.length,
        itemsFailed: mapped.errors.length,
        extractionTimeMs: mapped.extractionTimeMs,
      });

      return session.executionId
        ? {
            ...mapped,
            executionId: session.executionId,
            items: stampRun(mapped.items, session.executionId),
          }
        : mapped;
    } catch (error) {
      // A run that threw still happened, and the rows it half-wrote are
      // exactly the ones someone will need to find.
      await session.finalize(false, {
        itemsExtracted: 0,
        itemsFailed: 1,
        extractionTimeMs: Date.now() - pipelineStart,
      });
      return buildFailureResult<T>(error, warnings, errors, pipelineStart);
    }
  }

  /**
   * Resolve `${year}`/`${previousYear}` in the URL and query values (#1630).
   *
   * Once per run, on the run's own clock, so every page of one run asks for
   * the same year, and the next run, after New Year, asks for the new one.
   * `${stateCode}` was resolved at plugin load and is not touched here.
   */
  private resolveRequest(
    url: string,
    api: ApiSourceConfig,
  ): { baseUrl: string; requestApi: ApiSourceConfig } {
    const now = new Date();
    const baseUrl = resolveCalendarPlaceholders(url, api.timezone, now);
    if (!api.queryParams) return { baseUrl, requestApi: api };
    const queryParams = Object.fromEntries(
      Object.entries(api.queryParams).map(([key, value]) => [
        key,
        resolveCalendarPlaceholders(value, api.timezone, now),
      ]),
    );
    return { baseUrl, requestApi: { ...api, queryParams } };
  }

  /**
   * Report how many records `excludeRecords` dropped, as a count only: the
   * total is what shows an over-broad pattern, and record content stays out
   * of the log.
   */
  private reportExclusions(excluded: number, warnings: string[]): void {
    if (excluded === 0) return;
    const message = `Excluded ${excluded} record(s) matching excludeRecords`;
    this.logger.log(message);
    warnings.push(message);
  }

  /**
   * Resolve API key from environment variable.
   */
  private resolveApiKey(api: ApiSourceConfig): string | undefined {
    if (!api.apiKeyEnvVar) return undefined;

    const key = process.env[api.apiKeyEnvVar];
    if (!key) {
      this.logger.warn(`API key env var '${api.apiKeyEnvVar}' not set`);
    }
    return key;
  }

  /**
   * Fetch all pages from a paginated API endpoint.
   *
   * When onPage is provided (streaming mode), each page's items are passed to
   * the callback and NOT accumulated — returns an empty array. Cursor state is
   * always maintained so pagination advances correctly even when a callback
   * skips writing items (e.g. already-applied pages on retry).
   *
   * When omitted (accumulation mode), all items are collected and returned.
   */
  private async fetchAllPages(
    baseUrl: string,
    api: ApiSourceConfig,
    apiKey: string | undefined,
    warnings: string[],
    onPage?: (
      items: Record<string, unknown>[],
      pageIndex: number,
    ) => Promise<void>,
  ): Promise<Record<string, unknown>[]> {
    const allItems: Record<string, unknown>[] = [];
    let page = 0;
    let cursorParams: Record<string, string> | undefined;
    // Per-source override: an archive larger than limit × 10 (Legistar's ~500
    // events) would otherwise be truncated at the default cap (#1162).
    //
    // Clamped rather than trusted, mirroring linkDiscovery's maxLeafPages: a
    // NaN or zero here makes `page < maxPages` false immediately, so the loop
    // never runs, no warning fires, and the source reports zero items with no
    // diagnostic — the silent empty sync these caps exist to prevent.
    const configured = api.pagination?.maxPages ?? MAX_PAGES;
    const maxPages =
      Number.isFinite(configured) && configured >= 1
        ? Math.floor(configured)
        : MAX_PAGES;
    if (maxPages !== configured) {
      const message = `Invalid pagination.maxPages (${configured}); using ${maxPages}`;
      this.logger.warn(message);
      warnings.push(message);
    }

    while (page < maxPages) {
      const { items, body } = await this.fetchPage(
        baseUrl,
        api,
        apiKey,
        page,
        cursorParams,
      );

      if (items.length === 0) {
        this.logger.debug(`No more items on page ${page + 1}`);
        break;
      }

      if (onPage) {
        await onPage(items, page);
      } else {
        allItems.push(...items);
      }
      page++;

      const nextCursor = this.extractCursorParams(api, items, body);
      if (!nextCursor) break;
      cursorParams = nextCursor;

      await this.delay(PAGE_DELAY_MS);
    }

    if (page >= maxPages) {
      // Loud on purpose: a truncated archive that reports success is the
      // silent-undercount failure this pipeline keeps rediscovering.
      const message = `Reached max page limit (${maxPages}). More data may be available — raise pagination.maxPages for this source.`;
      this.logger.warn(message);
      warnings.push(message);
    }

    return allItems;
  }

  /**
   * Fetch a single page from the API.
   */
  private async fetchPage(
    baseUrl: string,
    api: ApiSourceConfig,
    apiKey: string | undefined,
    page: number,
    cursorParams: Record<string, string> | undefined,
  ): Promise<{
    items: Record<string, unknown>[];
    body: Record<string, unknown>;
  }> {
    const url = this.buildPageUrl(baseUrl, api, apiKey, page, cursorParams);
    // Origin and path only: the query carries the API key.
    this.logger.debug(
      `Fetching page ${page + 1}: ${url.origin}${url.pathname}`,
    );

    await this.hostSlot?.(url.toString());
    const response = await fetch(url.toString(), {
      method: api.method ?? "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(
        `API error HTTP ${response.status}: ${response.statusText}`,
      );
    }

    const body = (await response.json()) as Record<string, unknown>;
    const resultsPath = api.resultsPath ?? "results";
    const items = this.extractItems(body, resultsPath);

    return { items, body };
  }

  /**
   * Extract cursor parameters for the next page.
   * Returns undefined to stop, or a Record of all cursor params needed.
   */
  private extractCursorParams(
    api: ApiSourceConfig,
    items: Record<string, unknown>[],
    body: Record<string, unknown>,
  ): Record<string, string> | undefined {
    const pagination = api.pagination;
    if (!pagination) return undefined;

    if (pagination.type === "cursor") {
      return this.extractAllCursorValues(body);
    }

    // For offset/page pagination, stop if we got fewer items than the limit
    const limit = pagination.limit ?? 100;
    return items.length < limit ? undefined : {};
  }

  /**
   * Build the URL for a specific page of results.
   */
  private buildPageUrl(
    baseUrl: string,
    api: ApiSourceConfig,
    apiKey: string | undefined,
    page: number,
    cursorParams: Record<string, string> | undefined,
  ): URL {
    const url = new URL(baseUrl);

    // Add static query parameters from config
    if (api.queryParams) {
      for (const [key, value] of Object.entries(api.queryParams)) {
        url.searchParams.set(key, value);
      }
    }

    // Add API key (as query parameter)
    if (apiKey && api.apiKeyHeader) {
      url.searchParams.set(api.apiKeyHeader, apiKey);
    }

    // Add pagination parameters
    if (api.pagination) {
      this.applyPaginationParams(url, api.pagination, page, cursorParams);
    }

    return url;
  }

  /**
   * Apply pagination-specific query parameters to a URL.
   */
  private applyPaginationParams(
    url: URL,
    pagination: NonNullable<ApiSourceConfig["pagination"]>,
    page: number,
    cursorParams: Record<string, string> | undefined,
  ): void {
    const { type, pageParam, limitParam, limit } = pagination;
    const effectiveLimit = limit ?? 100;

    url.searchParams.set(limitParam ?? "per_page", String(effectiveLimit));

    switch (type) {
      case "offset":
        url.searchParams.set(
          pageParam ?? "offset",
          String(page * effectiveLimit),
        );
        break;
      case "page":
        if (page > 0) {
          url.searchParams.set(pageParam ?? "page", String(page + 1));
        }
        break;
      case "cursor":
        if (cursorParams) {
          for (const [key, value] of Object.entries(cursorParams)) {
            url.searchParams.set(key, value);
          }
        }
        break;
    }
  }

  /**
   * Extract items array from a JSON response using a dot-separated path.
   * e.g., "results" → body.results, "data.items" → body.data.items
   */
  private extractItems(
    body: Record<string, unknown>,
    resultsPath: string,
  ): Record<string, unknown>[] {
    // Envelope-free responses: the body IS the array. OData services such as
    // Legistar's Web API return a bare `[...]` (#1162). Accept it whenever the
    // body is an array, so `resultsPath: "$"` is explicit but a config that
    // simply omits the path still works rather than silently yielding zero.
    if (Array.isArray(body)) {
      return body as Record<string, unknown>[];
    }
    if (resultsPath === "$") return [];

    const parts = resultsPath.split(".");
    let current: unknown = body;

    for (const part of parts) {
      if (
        current &&
        typeof current === "object" &&
        !Array.isArray(current) &&
        part in (current as Record<string, unknown>)
      ) {
        current = (current as Record<string, unknown>)[part];
      } else {
        return [];
      }
    }

    if (!Array.isArray(current)) return [];
    return current as Record<string, unknown>[];
  }

  /**
   * Extract all cursor values for next page from API response.
   * FEC-style: { pagination: { last_indexes: { last_index: "...", sort_null_only: true, last_X: "..." } } }
   * Sends ALL values from last_indexes as query params — FEC requires them all.
   */
  private extractAllCursorValues(
    body: Record<string, unknown>,
  ): Record<string, string> | undefined {
    const pagination = body["pagination"] as
      | Record<string, unknown>
      | undefined;
    if (!pagination) return undefined;

    // FEC style: pagination.last_indexes contains all cursor params
    const lastIndexes = pagination["last_indexes"] as
      | Record<string, unknown>
      | undefined;
    if (lastIndexes) {
      const params: Record<string, string> = {};
      let hasValues = false;
      for (const [key, value] of Object.entries(lastIndexes)) {
        if (
          value !== null &&
          value !== undefined &&
          (typeof value === "string" ||
            typeof value === "number" ||
            typeof value === "boolean")
        ) {
          params[key] = String(value);
          hasValues = true;
        }
      }
      return hasValues ? params : undefined;
    }

    // Generic fallback: look for common cursor keys
    for (const key of ["last_index", "cursor", "next_cursor", "next"]) {
      const val = pagination[key];
      if (typeof val === "string" || typeof val === "number") {
        return { [key]: String(val) };
      }
    }

    return undefined;
  }

  /**
   * Apply the source's record-level transforms, in order: rename keys, then
   * build composite fields from the renamed record.
   *
   * Single entry point on purpose — the streaming and buffered paths both
   * call it, so a transform can't land on one and silently miss the other.
   */
  private applyFieldTransforms(
    record: Record<string, unknown>,
    api: ApiSourceConfig,
    warnings: string[],
  ): void {
    if (api.fieldMappings) {
      this.remapFields(record, api.fieldMappings);
    }
    if (api.compositeFields) {
      this.applyCompositeFields(record, api.compositeFields, warnings);
    }
  }

  /**
   * Build fields by interpolating other fields of the same record (#1162),
   * reusing the extractor's template engine so API and HTML sources share one
   * composite syntax and one all-or-nothing rule.
   *
   * Runs after `fieldMappings`, so templates reference the POST-rename names —
   * whichever names the domain schema will see.
   */
  private applyCompositeFields(
    record: Record<string, unknown>,
    compositeFields: NonNullable<ApiSourceConfig["compositeFields"]>,
    warnings: string[],
  ): void {
    for (const [targetField, config] of Object.entries(compositeFields)) {
      const { template, timezone } =
        typeof config === "string"
          ? { template: config, timezone: undefined }
          : config;

      const { value, missing } = resolveCompositeTemplate(template, record);
      if (value === undefined) {
        // Delete rather than leave: a stale value from fieldMappings under the
        // same key would otherwise survive and quietly defeat the
        // all-or-nothing rule this field's contract promises.
        deleteNestedValue(record, targetField);
        this.recordCompositeMiss(targetField, missing, warnings);
        continue;
      }

      if (!timezone) {
        setNestedValue(record, targetField, value);
        continue;
      }

      const instant = zonedWallClockToISO(value, timezone);
      if (instant === undefined) {
        deleteNestedValue(record, targetField);
        this.recordCompositeMiss(
          targetField,
          [`unparseable in ${timezone}: "${value}"`],
          warnings,
        );
        continue;
      }
      setNestedValue(record, targetField, instant);
    }
  }

  /**
   * Surface an unresolved composite as a counted warning, not just a debug
   * line. The HTML path reports these through the #966 drift diagnostics; an
   * API composite that quietly stops resolving — because the upstream renamed
   * a field — should be equally visible. Deduped so one broken template
   * doesn't emit a warning per record across a 500-row sync.
   */
  private recordCompositeMiss(
    targetField: string,
    missing: string[],
    warnings: string[],
  ): void {
    const message = `Composite field "${targetField}" unresolved — missing: ${missing.join(", ")}`;
    if (!warnings.includes(message)) {
      warnings.push(message);
      this.logger.warn(message);
    }
  }

  /**
   * Remap field names on a record using a mapping dictionary.
   * Renames keys in-place (e.g., "committee_id" → "committeeId").
   */
  private remapFields(
    record: Record<string, unknown>,
    mappings: Record<string, string>,
  ): void {
    for (const [sourceKey, targetKey] of Object.entries(mappings)) {
      if (sourceKey in record && sourceKey !== targetKey) {
        const value = record[sourceKey];
        delete record[sourceKey];
        setNestedValue(record, targetKey, value);
      }
    }
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
