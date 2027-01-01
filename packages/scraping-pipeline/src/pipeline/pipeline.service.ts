/**
 * Scraping Pipeline Service
 *
 * Orchestrates the 4-stage pipeline:
 * 1. Structural Analysis (AI, cached) → manifest
 * 2. Manifest Comparison (hash check) → reuse or re-derive
 * 3. Content Extraction (Cheerio, deterministic) → raw records
 * 4. Domain Mapping (Zod validation) → typed domain objects
 *
 * Plus self-healing: if extraction fails, re-trigger analysis once.
 */

import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import type {
  BatchCallback,
  ArchiveIngestOptions,
  BulkDownloadScope,
  PipelineExecuteOptions,
  DataSourceConfig,
  ExtractionResult,
  ILLMProvider,
  RawExtractionResult,
  StructuralAnalysisResult,
  StructuralManifest,
} from "@opuspopuli/common";
// Value import: DataType is a string enum and is compared against, not only
// used in type position.
import { DataType, RowProvenance } from "@opuspopuli/common";
import { ExtractionProvider } from "@opuspopuli/extraction-provider";
import {
  StructuralAnalyzerService,
  manifestConfigHash,
} from "../analysis/structural-analyzer.service.js";
import { computeStructureHash } from "../analysis/structure-hasher.js";
import { ManifestStoreService } from "../manifest/manifest-store.service.js";
import { ManifestComparator } from "../manifest/manifest-comparator.js";
import { ManifestExtractorService } from "../extraction/manifest-extractor.service.js";
import { DomainMapperService } from "../mapping/domain-mapper.service.js";
import { SelfHealingService } from "../healing/self-healing.service.js";
import { BulkDownloadHandler } from "../handlers/bulk-download.handler.js";
import { ApiIngestHandler } from "../handlers/api-ingest.handler.js";
import { withPublicComment } from "../handlers/agenda-passage.js";
import { PdfExtractHandler } from "../handlers/pdf-extract.handler.js";
import { MinutesIngestHandler } from "../handlers/minutes-ingest.handler.js";
import { DetailCrawlerService } from "../crawling/detail-crawler.service.js";
import { extractLegislativeDigest } from "../crawling/legislative-digest.js";
import { legislativeDigestMarkersOf } from "../crawling/document-markers.js";
import { LinkDiscoveryService } from "../crawling/link-discovery.service.js";
import {
  MANIFEST_MISSING_CALLBACK,
  type ManifestMissingArgs,
} from "../scraping-pipeline.module.js";
import {
  ExecutionTrackerService,
  type ExecutionSession,
} from "./execution-tracker.service.js";
import type { ArchiveContext } from "@opuspopuli/extraction-provider";
import { assertSamePage, resolveFetchUrl } from "./fetch-url.js";

/**
 * Stamp each item with the run that produced it (#1280).
 *
 * Applied per item rather than returned once per source because
 * `fetchByDataType` merges the items of several sources into a single array —
 * attribution recorded per source would be lost in that merge, and a row from
 * the AG initiatives page would be indistinguishable from one scraped off a
 * county registrar.
 *
 * Non-object items are returned untouched: nothing in the civic model is a
 * bare string today, but a mapper returning one should not crash a sync over
 * bookkeeping.
 */
function stampProvenance<T>(items: T[], provenance: RowProvenance): T[] {
  return items.map((item) =>
    item && typeof item === "object" ? { ...item, ...provenance } : item,
  );
}

/** Read `sourceVersionId` off a record without asserting its shape. */
function sourceVersionIdOf(item: unknown): string | undefined {
  if (!item || typeof item !== "object") return undefined;
  const value = (item as Record<string, unknown>).sourceVersionId;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Read `externalId` off a record without asserting its shape. */
function externalIdOf(item: unknown): string | undefined {
  if (!item || typeof item !== "object") return undefined;
  const value = (item as Record<string, unknown>).externalId;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Carry each item's `sourceVersionId` across the mapping boundary (#1306).
 *
 * The detail crawler stamps it PER ITEM, at the fetch, because each row's text
 * came from its own document — then domain mapping validates with Zod, and
 * `.parse()` drops every key the domain schema does not declare. So the id was
 * computed, used to archive the bytes, and thrown away one stage later.
 *
 * `stampProvenance` cannot cover this: it applies ONE provenance object to
 * every item in a result, which is right for the run columns and wrong here —
 * a shared reference would point most rows at some other document's bytes.
 *
 * Matched on `externalId`, not position, because mapping drops rows that fail
 * the schema and the two arrays stop corresponding the moment it does. Items
 * that carry no externalId fall back to position, and only when nothing was
 * dropped.
 */
function preserveSourceVersionIds<T>(
  raw: RawExtractionResult,
  mapped: ExtractionResult<T>,
): ExtractionResult<T> {
  const byExternalId = new Map<string, string>();
  const positional: (string | undefined)[] = [];

  for (const item of raw.items) {
    const sourceVersionId = sourceVersionIdOf(item);
    positional.push(sourceVersionId);
    const externalId = externalIdOf(item);
    // First writer wins: if two raw rows share an externalId, the one that
    // brought bytes is the one that archived them.
    if (externalId && sourceVersionId && !byExternalId.has(externalId)) {
      byExternalId.set(externalId, sourceVersionId);
    }
  }

  if (byExternalId.size === 0 && !positional.some(Boolean)) return mapped;

  const sameLength = raw.items.length === mapped.items.length;

  return {
    ...mapped,
    items: mapped.items.map((item, index) => {
      if (!item || typeof item !== "object") return item;
      if (sourceVersionIdOf(item)) return item;

      const externalId = externalIdOf(item);
      const sourceVersionId = externalId
        ? byExternalId.get(externalId)
        : sameLength
          ? positional[index]
          : undefined;

      return sourceVersionId ? { ...item, sourceVersionId } : item;
    }),
  };
}

/** Surfaced on the result, so a heal that could not run is not silent. */
const HEAL_FAILED =
  "Self-heal re-analysis failed — kept this run's result; the reason is in the warning log";

/** A blank summary, with detail text a digest could come from (#1261). */
function needsDigest(
  item: Record<string, unknown>,
): item is Record<string, unknown> & { fullText: string } {
  const summary = typeof item.summary === "string" ? item.summary : "";
  return (
    !summary.trim() && typeof item.fullText === "string" && !!item.fullText
  );
}

@Injectable()
export class ScrapingPipelineService {
  private readonly logger = new Logger(ScrapingPipelineService.name);

  constructor(
    // Ingestion lane (roadmap §6.4). Passed on to detail crawling and PDF
    // extraction, both of which are throughput-bound extraction rather than
    // synthesis.
    @Inject("LLM_INGESTION_PROVIDER") private readonly llm: ILLMProvider,
    private readonly extraction: ExtractionProvider,
    private readonly analyzer: StructuralAnalyzerService,
    private readonly manifestStore: ManifestStoreService,
    private readonly extractor: ManifestExtractorService,
    private readonly mapper: DomainMapperService,
    private readonly healing: SelfHealingService,
    private readonly bulkDownload: BulkDownloadHandler,
    private readonly apiIngest: ApiIngestHandler,
    private readonly pdfExtract: PdfExtractHandler,
    private readonly minutesIngest: MinutesIngestHandler,
    private readonly detailCrawler: DetailCrawlerService,
    private readonly linkDiscovery: LinkDiscoveryService,
    @Optional()
    @Inject(MANIFEST_MISSING_CALLBACK)
    private readonly onManifestMissing:
      | ((args: ManifestMissingArgs) => Promise<void>)
      | null,
    /**
     * Records which run produced which rows (#1280). Optional so the pipeline
     * still runs where nothing is bound; a run then records nothing, and
     * beginSession says so rather than failing silently.
     *
     * `@Inject` is REQUIRED here and is not redundant with the type. The
     * annotation is a union (`… | null`), and TypeScript emits `Object` as the
     * `design:paramtypes` entry for any union — so with `@Optional()` alone
     * Nest resolves a token of `Object`, finds no provider, and injects
     * undefined. The `= null` default then takes over and the pipeline runs
     * with tracking silently off, which is exactly what #1280 set out to end:
     * every data type except campaign_finance recorded zero executions,
     * because the bulk and api handlers are constructed by hand with the
     * tracker passed explicitly while this service gets it by DI.
     */
    @Optional()
    @Inject(ExecutionTrackerService)
    private readonly executionTracker: ExecutionTrackerService | null = null,
  ) {}

  /**
   * Fetch HTML, run structural analysis, persist the manifest, and return its ID.
   * Called by the structural-analysis-worker on cache miss / stale-refresh.
   */
  async performManifestAnalysis(
    regionId: string,
    sourceUrl: string,
    dataType: string,
    contentGoal = "",
    category?: string,
    hints?: string[],
    fetchUrl: string = sourceUrl,
  ): Promise<{ manifestId: string; manifestVersion: number }> {
    assertSamePage(fetchUrl, sourceUrl);
    const fetchResult = await this.extraction.fetchWithRetry(fetchUrl);
    const html = fetchResult.content;

    const source = {
      url: sourceUrl,
      dataType: dataType as DataType,
      contentGoal,
      category,
      hints,
      sourceType: "html_scrape" as const,
    };

    const manifest = await this.analyzer.analyze(html, source);
    manifest.regionId = regionId;
    manifest.version = await this.manifestStore.getNextVersion(
      regionId,
      sourceUrl,
      dataType as DataType,
    );
    manifest.structureHash = computeStructureHash(html);
    await this.manifestStore.save(manifest);

    return { manifestId: manifest.id, manifestVersion: manifest.version };
  }

  /**
   * Execute the pipeline for a data source.
   * Routes to the appropriate handler based on sourceType.
   *
   * @param source - Data source configuration
   * @param regionId - The region this source belongs to
   * @returns Typed extraction result with items and diagnostics
   */
  async invalidateManifest(
    regionId: string,
    sourceUrl: string,
  ): Promise<number> {
    return this.manifestStore.invalidate(regionId, sourceUrl);
  }

  async execute<T>(
    source: DataSourceConfig,
    regionId: string,
    onBatch?: BatchCallback<T>,
    pipelineJobId?: string,
    options?: PipelineExecuteOptions,
  ): Promise<ExtractionResult<T>> {
    const result = await this.route<T>(
      source,
      regionId,
      onBatch,
      pipelineJobId,
      options,
    );
    return this.withPublicComment(source, regionId, result);
  }

  /**
   * A meetings source that names a public-comment passage (#1495): each
   * upcoming meeting's agenda is read for it, and what couldn't be shown is
   * a warning on the run, logged here.
   */
  private async withPublicComment<T>(
    source: DataSourceConfig,
    regionId: string,
    result: ExtractionResult<T>,
  ): Promise<ExtractionResult<T>> {
    const read = await withPublicComment(source, result, this.extraction, {
      regionId,
    });
    for (const warning of read.warnings.slice(result.warnings.length)) {
      this.logger.warn(warning);
    }
    return read;
  }

  private async route<T>(
    source: DataSourceConfig,
    regionId: string,
    onBatch?: BatchCallback<T>,
    pipelineJobId?: string,
    options?: PipelineExecuteOptions,
  ): Promise<ExtractionResult<T>> {
    const sourceType = source.sourceType ?? "html_scrape";

    switch (sourceType) {
      case "bulk_download":
        return this.executeBulkDownload<T>(
          source,
          regionId,
          onBatch,
          pipelineJobId,
          options?.bulkDownloads,
        );
      case "api":
        return this.executeApiIngest<T>(source, regionId, pipelineJobId);
      case "pdf":
        return this.executePdfExtract<T>(source, regionId);
      case "pdf_archive":
        return this.trackRun(source, regionId, pipelineJobId, (session) =>
          this.executePdfArchive<T>(source, regionId, options, session),
        );
      case "html_scrape":
      default:
        return this.trackRun(source, regionId, pipelineJobId, (session) =>
          this.executeHtmlScrape<T>(
            source,
            regionId,
            session,
            options?.maxItems,
          ),
        );
    }
  }

  /**
   * Record a pipeline_executions row around a scrape, and stamp its id onto
   * the result.
   *
   * The session opens here rather than inside executeHtmlScrape because that
   * method has several exits — static manifest, self-heal, link discovery —
   * and recurses once per leaf page. Opening it per call would produce one
   * execution row per leaf and leave the early exits unfinalised; opening it here
   * gives exactly one run per configured source, which is what
   * `pipeline_executions` is keyed on.
   *
   * bulk_download and api ingestion are absent deliberately: their handlers
   * already open their own sessions, with resume semantics this path has no
   * use for.
   */
  private async trackRun<T>(
    source: DataSourceConfig,
    regionId: string,
    pipelineJobId: string | undefined,
    run: (session: ExecutionSession) => Promise<ExtractionResult<T>>,
  ): Promise<ExtractionResult<T>> {
    const session = await ExecutionTrackerService.beginSession(
      this.executionTracker,
      pipelineJobId,
      { regionId, sourceUrl: source.url, dataType: source.dataType },
    );

    const startedAt = Date.now();

    try {
      const result = await run(session);

      await session.finalize(result.success, {
        itemsExtracted: result.itemCount ?? result.items.length,
        itemsFailed: result.errors.length,
        extractionTimeMs: result.extractionTimeMs,
        ...(result.promptHash && {
          promptHash: result.promptHash,
          promptVersion: result.promptVersion,
        }),
      });

      if (!session.executionId) return result;

      return {
        ...result,
        executionId: session.executionId,
        items: stampProvenance(result.items, {
          pipelineExecutionId: session.executionId,
          manifestId: result.manifestId,
          manifestVersion: result.manifestVersion,
        }),
      };
    } catch (error) {
      // A run that threw still happened, and the rows it half-wrote are
      // exactly the ones someone will need to find.
      await session.finalize(false, {
        itemsExtracted: 0,
        itemsFailed: 1,
        extractionTimeMs: Date.now() - startedAt,
      });
      throw error;
    }
  }

  /**
   * Execute pdf_archive ingestion: listing-walk → per-PDF fetch +
   * pdf-parse → emit one MinutesWithActions per document. The
   * downstream backend linker mines stored rawText to produce
   * LegislativeAction rows post-sync.
   */
  private async executePdfArchive<T>(
    source: DataSourceConfig,
    regionId: string,
    options?: ArchiveIngestOptions,
    session?: ExecutionSession,
  ): Promise<ExtractionResult<T>> {
    // Pass the run through so archived minutes PDFs are linked to it, the
    // same way detail pages are (#1276 left this unset; #1280 supplies it).
    return this.minutesIngest.execute(
      source,
      regionId,
      options,
      session?.executionId ?? undefined,
    ) as unknown as Promise<ExtractionResult<T>>;
  }

  /**
   * Execute extraction using caller-supplied selectors, bypassing AI analysis.
   * No LLM call, no manifest store, no self-heal loop.
   */
  private async executeStaticManifest<T>(
    source: DataSourceConfig,
    regionId: string,
    html: string,
    pipelineStart: number,
    session?: ExecutionSession,
    maxItems?: number,
  ): Promise<ExtractionResult<T>> {
    const sm = source.staticManifest!;
    const syntheticManifest = {
      id: `static-${regionId}-${source.dataType}`,
      regionId,
      sourceUrl: source.url,
      dataType: source.dataType,
      version: 0,
      structureHash: "static",
      promptHash: "static",
      extractionRules: {
        containerSelector: sm.containerSelector,
        itemSelector: sm.itemSelector,
        fieldMappings: sm.fieldMappings,
      },
      isActive: true,
      successCount: 0,
      failureCount: 0,
      createdAt: new Date(),
      lastCheckedAt: new Date(),
    };

    const extracted = this.extractor.extract(
      html,
      syntheticManifest as never,
      source.url,
    );

    // Enrichment runs here too (#1219).
    //
    // It did not, and choosing a static manifest therefore SILENTLY disabled
    // detail-page and PDF enrichment — a config decision about selectors
    // quietly changing which pipeline stages run at all. Pinning the
    // California AG manifest fixed its extraction (46/46 items, correct
    // titles) and simultaneously stopped it fetching the 44 Attorney General
    // summaries that were the entire point, because this method returned
    // before Stage 3.5.
    //
    // Nothing errored. The run got FASTER — 3 seconds instead of 44 — which is
    // exactly what a silently skipped stage looks like from the outside.
    // No manifestId: this path's manifest is synthetic (`static-<region>-<type>`)
    // and has no structural_manifests row, so linking it would fail the FK and
    // lose the artifact to a warning.
    const rawResult = await this.enrichWithDetails(
      extracted,
      source,
      {
        regionId,
        dataType: source.dataType,
        ...(session?.executionId && { executionId: session.executionId }),
      },
      maxItems,
    );

    // Stage 4 runs here too — and for the same reason Stage 3.5 above does.
    //
    // This method used to end `return rawResult as unknown as
    // ExtractionResult<T>`, and that cast was false: `rawResult` holds raw
    // `Record<string, unknown>` rows, not domain objects. So a staticManifest
    // silently disabled domain mapping, exactly as it had once disabled
    // enrichment — the defect the comment above documents, one stage later and
    // directly beneath it.
    //
    // What a static source therefore lost: Zod validation (an invalid `status`
    // or a missing `title` persisted instead of being rejected),
    // `cleanPropositionTitle`, the #1219 summary-echo lint, the schemaRejects
    // diagnostics — and `sourceUrl: record.sourceUrl ?? record.detailUrl`,
    // which is the ONLY place `sourceUrl` is derived. That last one is why
    // every static source left `source_url` null: all 15 Sonoma measures, and
    // the two California initiatives that appear on the AG list but never on
    // the SoS one.
    //
    // Measured over all three live static sources before changing this:
    // 12 + 3 + 46 items extracted, 61 of 61 mapped, NONE dropped, and all 61
    // gained a `sourceUrl`.
    const result = this.mapRaw<T>(rawResult, source);

    const duration = Date.now() - pipelineStart;
    const dropped = rawResult.items.length - result.items.length;
    this.logger.log(
      `Pipeline complete [static]: ${result.items.length} items extracted in ${duration}ms` +
        // Never silent about a drop. Mapping rejects a row that fails the
        // domain schema, and a quiet count is how a config change that
        // invalidates every row looks like a successful run.
        (dropped > 0
          ? ` (${dropped} of ${rawResult.items.length} dropped by domain mapping)`
          : ""),
    );
    return result;
  }

  /**
   * Execute the HTML scraping pipeline (original behavior).
   * AI structural analysis → Cheerio extraction → domain mapping.
   */
  private async executeHtmlScrape<T>(
    source: DataSourceConfig,
    regionId: string,
    session?: ExecutionSession,
    maxItems?: number,
  ): Promise<ExtractionResult<T>> {
    // Hub-shaped source (#1164): resolve the real extraction targets first,
    // then run this same pipeline once per leaf page.
    if (source.linkDiscovery) {
      return this.executeLinkDiscovery<T>(source, regionId, session, maxItems);
    }

    const pipelineStart = Date.now();
    this.logger.log(
      `Pipeline started [html_scrape]: ${regionId}/${source.dataType} from ${source.url}`,
    );

    // Fetch HTML
    // A source may outlast the provider's default timeout (#1614).
    const fetchUrl = resolveFetchUrl(source);
    const fetchResult = source.fetchTimeoutMs
      ? await this.extraction.fetchWithRetry(fetchUrl, {
          timeout: source.fetchTimeoutMs,
        })
      : await this.extraction.fetchWithRetry(fetchUrl);
    const html = fetchResult.content;

    // Stage 1+2: Get or derive manifest
    // When a staticManifest is provided in the source config, bypass AI analysis
    // entirely — no LLM call, no manifest persistence, no self-heal loop.
    if (source.staticManifest) {
      return this.executeStaticManifest<T>(
        source,
        regionId,
        html,
        pipelineStart,
        session,
        maxItems,
      );
    }

    const analysisResult = await this.getOrDeriveManifest(
      source,
      regionId,
      html,
    );

    // Cold manifest miss with async worker configured — skip extraction this run.
    if (analysisResult === null) {
      const totalMs = Date.now() - pipelineStart;
      this.logger.log(
        `Pipeline deferred [${regionId}/${source.dataType}] — manifest analysis enqueued (${totalMs}ms)`,
      );
      return {
        items: [] as T[],
        manifestVersion: 0,
        success: true,
        warnings: [],
        errors: [],
        extractionTimeMs: 0,
        pendingManifestAnalysis: true,
      };
    }

    const manifest = analysisResult.manifest;

    // Stage 3: Extract content using manifest
    let rawResult = this.extractor.extract(html, manifest, source.url);
    let effectiveVersion = manifest.version;

    // Self-healing: check if extraction results are acceptable. Passing the
    // stored lastItemCount lets the validator flag a sharp *drop* (e.g. 13 → 1),
    // not just a total zero (#911).
    const healingDecision = this.healing.evaluate(
      rawResult,
      manifest,
      manifest.lastItemCount,
    );

    let healAttempted = false;
    if (healingDecision.shouldHeal) {
      // Stale cached rules produced degraded output. Re-derive and re-extract
      // in THIS run — even in async/worker mode — so the sync self-heals
      // immediately instead of silently returning the degraded set and
      // deferring to a background refresh that may not converge (#911).
      this.logger.warn(
        `Self-healing: re-analyzing ${source.url} — ${healingDecision.reason}`,
      );
      const healed = await this.healManifest(
        source,
        regionId,
        html,
        manifest,
        rawResult,
      );
      rawResult = healed.rawResult;
      effectiveVersion = healed.version;
      healAttempted = true;
    } else {
      // Original manifest worked — record success (updating the drift baseline)
      // and refresh the checked timestamp.
      await this.manifestStore.incrementSuccess(
        manifest.id,
        rawResult.items.length,
      );
      await this.manifestStore.markChecked(manifest.id);
    }

    // Stage 3.5: Enrich items with detail page content (if detailUrl extracted)
    rawResult = await this.enrichWithDetails(
      rawResult,
      source,
      {
        regionId,
        dataType: source.dataType,
        manifestId: manifest.id,
        ...(session?.executionId && { executionId: session.executionId }),
      },
      maxItems,
    );

    // Stage 4: Map to domain types
    let result = this.mapRaw<T>(rawResult, source);

    // Stage 4.5: Mapping-aware heal (#966 W1). A drifted selector that
    // matches the wrong elements passes the pre-mapping gate — extraction
    // "succeeds" — while the domain schema rejects everything. Re-derive
    // once when mapping losses reveal that, bounded by the same
    // one-heal-per-run rule as the pre-mapping path.
    const mappingDecision = this.healing.evaluateMapping(
      rawResult,
      result,
      manifest,
      healAttempted,
    );
    if (mappingDecision.shouldHeal) {
      this.logger.warn(
        `Self-healing: re-analyzing ${source.url} — ${mappingDecision.reason}`,
      );
      healAttempted = true;
      ({ result, effectiveVersion } = await this.healAfterMapping<T>(
        source,
        regionId,
        html,
        manifest,
        { result, effectiveVersion, rawResult },
        maxItems,
        session,
      ));
    }
    result.manifestVersion = effectiveVersion;
    // The manifest a row was extracted under. Region config is baked into the
    // image, so this points at a deployed artifact rather than a mutable local
    // value (#1280).
    result.manifestId = manifest.id;

    const totalMs = Date.now() - pipelineStart;
    this.logger.log(
      `Pipeline complete: ${result.items.length} items extracted in ${totalMs}ms ` +
        `(cache: ${analysisResult.fromCache}, heal: ${healAttempted})`,
    );

    return result;
  }

  /**
   * Execute a linkDiscovery source (#1164): navigate hub → leaf pages,
   * then run the standard html_scrape pipeline once per leaf with an
   * effective source whose `url` is the leaf. Manifests are therefore
   * keyed per leaf URL — each new election cycle's leaf gets its own
   * manifest (cold-start on first sight, extraction from the next run;
   * the standard async-analysis behavior).
   *
   * A discovery error (a step matching zero links anywhere) fails the
   * whole source loudly — that is the staleness alarm for a site
   * restructure. Per-leaf pipeline results are aggregated; one bad leaf
   * doesn't discard the others' items.
   */
  private async executeLinkDiscovery<T>(
    source: DataSourceConfig,
    regionId: string,
    session?: ExecutionSession,
    /**
     * Passed to each leaf, so the cap applies PER LEAF here rather than across
     * the hub — the effective bound for a hub source is leaves x maxItems.
     * Stated rather than left to be discovered: it still bounds work, which
     * unbounded leaves did not, and no representatives source uses link
     * discovery today (#1164 is civics-shaped).
     */
    maxItems?: number,
  ): Promise<ExtractionResult<T>> {
    const pipelineStart = Date.now();
    this.logger.log(
      `Pipeline started [html_scrape+linkDiscovery]: ${regionId}/${source.dataType} from ${source.url}`,
    );

    const discovery = await this.linkDiscovery.discover(source);
    if (discovery.errors.length > 0) {
      this.logger.error(
        `Link discovery failed for ${source.url}: ${discovery.errors.join("; ")}`,
      );
      return {
        items: [] as T[],
        manifestVersion: 0,
        success: false,
        warnings: discovery.warnings,
        errors: discovery.errors,
        extractionTimeMs: Date.now() - pipelineStart,
      };
    }

    const aggregate: ExtractionResult<T> = {
      items: [],
      manifestVersion: 0,
      success: true,
      warnings: [...discovery.warnings],
      errors: [],
      extractionTimeMs: 0,
    };

    for (const leafUrl of discovery.leafUrls) {
      const leafSource: DataSourceConfig = {
        ...source,
        url: leafUrl,
        linkDiscovery: undefined,
      };

      let leafResult: ExtractionResult<T>;
      try {
        leafResult = await this.executeHtmlScrape<T>(
          leafSource,
          regionId,
          session,
          maxItems,
        );
      } catch (error) {
        // Soft-fail per leaf, matching the discovery walk and the detail
        // crawler: a leaf that 404s mid-cycle must not discard the measures
        // already extracted from its siblings.
        const message = (error as Error).message;
        this.logger.warn(`Leaf extraction failed for ${leafUrl}: ${message}`);
        aggregate.errors.push(`[${leafUrl}] ${message}`);
        aggregate.success = false;
        continue;
      }

      aggregate.items.push(...leafResult.items);
      aggregate.warnings.push(
        ...leafResult.warnings.map((w) => `[${leafUrl}] ${w}`),
      );
      aggregate.errors.push(
        ...leafResult.errors.map((e) => `[${leafUrl}] ${e}`),
      );
      aggregate.success = aggregate.success && leafResult.success;
      aggregate.manifestVersion = Math.max(
        aggregate.manifestVersion,
        leafResult.manifestVersion,
      );
      if (leafResult.pendingManifestAnalysis) {
        aggregate.pendingManifestAnalysis = true;
      }
      // Leaves share the run's prompt template, so any leaf's names it.
      if (leafResult.promptHash) {
        aggregate.promptHash = leafResult.promptHash;
        aggregate.promptVersion = leafResult.promptVersion;
      }
      if (leafResult.selectorFailures?.length) {
        aggregate.selectorFailures = [
          ...(aggregate.selectorFailures ?? []),
          ...leafResult.selectorFailures,
        ];
      }
    }

    aggregate.extractionTimeMs = Date.now() - pipelineStart;
    this.logger.log(
      `Pipeline complete [linkDiscovery]: ${aggregate.items.length} items from ` +
        `${discovery.leafUrls.length} leaf page(s) in ${aggregate.extractionTimeMs}ms` +
        (aggregate.pendingManifestAnalysis
          ? " (some leaves pending manifest analysis)"
          : ""),
    );
    return aggregate;
  }

  /**
   * An item with no detailUrl uses its website as one, but only when the
   * source declares `detailFields` (#1643).
   *
   * The website is whatever the roster linked: a district page, a staff
   * directory entry, a campaign site. With declared selectors the crawler
   * reads only what they name, and #1642 reports it when they stop matching.
   * Without them its plan for that page is an AI guess, and a guess about a
   * news feed is how widgets got stored as a supervisor's biography (#1612).
   *
   * `secondaryDetail` alone does not count: the primary page would still be
   * read by a guessed plan. A detailUrl the source maps itself is left alone:
   * that link was chosen.
   */
  private fallBackToWebsite(
    items: RawExtractionResult["items"],
    source: DataSourceConfig,
  ): void {
    const declared = source.detailFields !== undefined;
    let skipped = 0;
    for (const item of items) {
      if (item.detailUrl) continue;
      const website =
        item["contactInfo.website"] ??
        (item.contactInfo as Record<string, unknown> | undefined)?.website;
      if (typeof website !== "string" || website.trim() === "") continue;
      if (declared) {
        item.detailUrl = website;
      } else {
        skipped++;
      }
    }
    if (skipped > 0) {
      this.logger.log(
        `${skipped} item(s) from ${source.url} have a website but no detail ` +
          `link; not crawled, because the source declares no detailFields`,
      );
    }
  }

  /**
   * Stage 4: map raw rows to domain types, keeping what only the raw result
   * knows: each row's archived fetch (#1306), and the prompt behind a derived
   * detail plan (#1644), which `trackRun` records on the execution.
   *
   * The prompt is carried here rather than in the mapper, whose source is
   * hashed into BULK_MAPPING_VERSION: an edit there re-imports every bulk row.
   */
  private mapRaw<T>(
    raw: RawExtractionResult,
    source: DataSourceConfig,
  ): ExtractionResult<T> {
    const mapped = preserveSourceVersionIds(
      raw,
      this.mapper.map<T>(raw, source),
    );
    if (!raw.promptHash) return mapped;
    return {
      ...mapped,
      promptHash: raw.promptHash,
      promptVersion: raw.promptVersion,
    };
  }

  /**
   * Stage 3.5: enrich items that carry a detailUrl with detail-page content.
   * Shared by the main path and the mapping-aware heal.
   */
  private async enrichWithDetails(
    rawResult: RawExtractionResult,
    source: DataSourceConfig,
    archive?: ArchiveContext,
    maxItems?: number,
  ): Promise<RawExtractionResult> {
    this.fallBackToWebsite(rawResult.items, source);

    // The cap bounds DETAIL FETCHES, not the roster (#1387). Rows beyond the
    // cap keep everything the single list request already gave us — name,
    // district, party — and simply lose their detailUrl, so the crawler (which
    // filters on it) never visits them. Dropping the rows instead would make a
    // smoke test silently shrink the corpus, which is a worse trade than a
    // smoke test that only enriches a few.
    //
    // Applied per source: `execute` is called once per data source, so a cap
    // of 5 on a region with an Assembly and a Senate source exercises both.
    if (maxItems !== undefined && maxItems > 0) {
      const withDetail = rawResult.items.filter((i) => i.detailUrl);
      if (withDetail.length > maxItems) {
        for (const item of withDetail.slice(maxItems)) {
          item.detailUrl = undefined;
        }
        this.logger.log(
          `Detail crawl capped at ${maxItems} of ${withDetail.length} ` +
            `item(s) for ${source.url} — roster rows are unaffected`,
        );
      }
    }
    let result = rawResult;
    if (result.items.some((item) => item.detailUrl)) {
      result = await this.detailCrawler.enrichItems(
        result,
        source,
        this.llm,
        archive,
      );
    }
    // The AG title-and-summary is a second, different PDF on the same row —
    // it feeds `summary`, where detailUrl feeds `fullText` (#1219).
    if (result.items.some((item) => item.summaryUrl)) {
      result = await this.detailCrawler.enrichSummaries(
        result,
        source,
        archive,
      );
    }
    if (source.dataType === DataType.PROPOSITIONS) {
      this.deriveSummariesFromDigest(result, source);
    }
    return result;
  }

  /**
   * Last resort for a measure that still has no summary: the Legislative
   * Counsel's Digest inside the detailUrl PDF already on `fullText` (#1261).
   *
   * Runs after both enrichment passes and only fills a BLANK summary, so a
   * genuine Attorney General title-and-summary is never overwritten by it.
   * The AG document is written for the ballot; the digest is written for
   * legislators. Where both exist the AG text is the better summary, and this
   * pass must not clobber it.
   *
   * Needs no fetch — the text was downloaded by `enrichItems`. Measured on the
   * eight live Secretary of State rows: five held a title echo and three were
   * empty; all eight yield a digest of 441-5,780 characters.
   */
  private deriveSummariesFromDigest(
    result: RawExtractionResult,
    source: DataSourceConfig,
  ): void {
    // Where the digest sits is the region's wording (#1560): a source that
    // declares none derives no summary from it.
    const markers = legislativeDigestMarkersOf(source.legislativeDigest);
    if (!markers) {
      const waiting = result.items.filter(needsDigest).length;
      // Visible, so a region config not yet re-synced isn't read as
      // "nothing to derive".
      if (waiting > 0) {
        result.warnings.push(
          `${waiting} item(s) without a summary: ${source.url} declares no legislativeDigest markers`,
        );
      }
      return;
    }
    let written = 0;
    let truncatedCount = 0;
    for (const item of result.items) {
      if (!needsDigest(item)) continue;

      const billId =
        typeof item.externalId === "string" ? item.externalId : undefined;
      const { text, droppedFraction, truncated } = extractLegislativeDigest(
        item.fullText,
        markers,
        billId,
      );
      if (!text) continue;

      item.summary = text;
      written += 1;
      if (truncated) truncatedCount += 1;
      if (droppedFraction) {
        // The OCR dropped a fraction glyph, so a number in this summary reads
        // as a bare "%". Not repairable from the text and never guessed — a
        // vote threshold is exactly the number that must not be invented.
        result.warnings.push(
          `Legislative digest for ${String(billId ?? "?")} has a percent sign ` +
            `with no number — the source PDF's OCR dropped a fraction glyph`,
        );
      }
    }
    if (written > 0) {
      this.logger.log(
        `Derived ${written} proposition summary(ies) from the Legislative Counsel's Digest` +
          (truncatedCount > 0
            ? `; ${truncatedCount} cut at a sentence boundary to fit the embedding window`
            : ""),
      );
    }
  }

  /**
   * Stage 4.5's heal: re-derive, then enrich and map the re-extraction the
   * same way the first pass was. Keeps whichever outcome mapped more items, so
   * a heal that fails or does no better never discards the original.
   */
  private async healAfterMapping<T>(
    source: DataSourceConfig,
    regionId: string,
    html: string,
    manifest: StructuralManifest,
    current: {
      result: ExtractionResult<T>;
      effectiveVersion: number;
      rawResult: RawExtractionResult;
    },
    maxItems: number | undefined,
    session: ExecutionSession | undefined,
  ): Promise<{ result: ExtractionResult<T>; effectiveVersion: number }> {
    const kept = {
      result: current.result,
      effectiveVersion: current.effectiveVersion,
    };
    const healed = await this.healManifest(
      source,
      regionId,
      html,
      manifest,
      current.rawResult,
    );
    if (healed.failed) {
      current.result.warnings.push(HEAL_FAILED);
      return kept;
    }
    const enriched = await this.enrichWithDetails(
      healed.rawResult,
      source,
      {
        regionId,
        dataType: source.dataType,
        manifestId: manifest.id,
        ...(session?.executionId && { executionId: session.executionId }),
      },
      maxItems,
    );
    const remapped = this.mapRaw<T>(enriched, source);
    return remapped.items.length > current.result.items.length
      ? { result: remapped, effectiveVersion: healed.version }
      : kept;
  }

  /**
   * Re-derive a manifest for a source whose cached rules produced degraded
   * output, then re-extract with the fresh manifest. Bounded to a single
   * re-analysis per run (healAttempted=true) so a genuinely-empty or
   * genuinely-shrunken source can't loop. Records the new drift baseline on
   * success. Returns the re-extracted result and the new manifest version.
   * See #911.
   *
   * When the re-analysis itself fails (malformed output, or a manifest that
   * breaks the field contract) it returns the stale result, marked `failed`
   * and carrying a warning, so the run keeps what it already has. Throwing
   * would fail the whole source and lose a partial result the heal was only
   * trying to improve.
   */
  private async healManifest(
    source: DataSourceConfig,
    regionId: string,
    html: string,
    staleManifest: StructuralManifest,
    staleResult: RawExtractionResult,
  ): Promise<{
    rawResult: RawExtractionResult;
    version: number;
    failed?: true;
  }> {
    await this.manifestStore.incrementFailure(staleManifest.id);

    let newManifest: StructuralManifest;
    try {
      newManifest = await this.analyzer.analyze(html, source);
    } catch (error) {
      this.logger.warn(
        `Self-heal re-analysis failed for ${source.url}: ${(error as Error).message}`,
      );
      return {
        rawResult: {
          ...staleResult,
          warnings: [...staleResult.warnings, HEAL_FAILED],
        },
        version: staleManifest.version,
        failed: true,
      };
    }
    newManifest.regionId = regionId;
    newManifest.version = await this.manifestStore.getNextVersion(
      regionId,
      source.url,
      source.dataType,
    );
    newManifest.structureHash = computeStructureHash(html);
    const saved = await this.manifestStore.save(newManifest);

    const rawResult = this.extractor.extract(html, saved, source.url);
    const secondCheck = this.healing.evaluate(
      rawResult,
      saved,
      undefined,
      true,
    );
    if (secondCheck.shouldHeal) {
      await this.manifestStore.incrementFailure(saved.id);
      this.logger.warn(
        `Self-heal re-extraction still degraded for ${source.url}: ` +
          `${rawResult.items.length} item(s)`,
      );
    } else {
      await this.manifestStore.incrementSuccess(
        saved.id,
        rawResult.items.length,
      );
    }

    return { rawResult, version: saved.version };
  }

  /**
   * Get an existing manifest or derive a new one via AI analysis.
   *
   * When onManifestMissing is wired:
   * - Cache miss  → callback fired, returns null (caller skips extraction this run)
   * - Cache stale → callback fired for background refresh, returns existing manifest
   *                 so extraction still runs with the old rules this run
   *
   * When onManifestMissing is null (default / local dev) the original inline
   * behaviour is preserved — LLM analysis runs synchronously.
   */
  private async getOrDeriveManifest(
    source: DataSourceConfig,
    regionId: string,
    html: string,
  ): Promise<StructuralAnalysisResult | null> {
    const currentStructureHash = computeStructureHash(html);
    const currentPromptHash = await this.analyzer.getCurrentPromptHash(
      source.dataType as DataType,
    );

    const existing = await this.manifestStore.findLatest(
      regionId,
      source.url,
      source.dataType as DataType,
    );

    const currentConfigHash = manifestConfigHash(source);
    const comparison = ManifestComparator.compare(
      existing,
      currentStructureHash,
      currentPromptHash,
      currentConfigHash,
    );

    if (comparison.canReuse && existing) {
      if (existing.configHash === undefined) {
        // Saved before the config axis (§4b): stamp it as current rather
        // than re-derive every manifest at once. Best-effort: a missed stamp
        // is retried on the next use, and must not fail the extraction.
        try {
          await this.manifestStore.stampConfigHash(
            existing.id,
            currentConfigHash,
          );
        } catch (error) {
          this.logger.warn(
            `Could not stamp the config hash on manifest ${existing.id}: ${(error as Error).name}`,
          );
        }
      }
      this.logger.debug(
        `Manifest cache hit for ${source.url} (v${existing.version})`,
      );
      return {
        manifest: existing,
        fromCache: true,
        structureChanged: false,
        analysisTimeMs: 0,
      };
    }

    const missReason = comparison.reason ?? "unknown";
    const isStale = !!existing && !comparison.canReuse;

    if (this.onManifestMissing) {
      // Async path: delegate analysis to the structural-analysis worker.
      const requestedBy = isStale ? "cache_stale" : "cache_miss";
      this.logger.log(
        `Manifest ${requestedBy} for ${source.url}: ${missReason} — enqueuing analysis`,
      );
      const fetchUrl = resolveFetchUrl(source);
      await this.onManifestMissing({
        regionId,
        sourceUrl: source.url,
        ...(fetchUrl !== source.url && { fetchUrl }),
        dataType: source.dataType,
        contentGoal: source.contentGoal,
        category: source.category,
        hints: source.hints,
        requestedBy,
      });

      if (isStale) {
        // Extract with old manifest this run; worker refreshes in background.
        return {
          manifest: existing!,
          fromCache: true,
          structureChanged: true,
          analysisTimeMs: 0,
        };
      }

      // Cold miss — no manifest at all. Signal caller to skip extraction.
      return null;
    }

    // Inline path (fallback when no callback configured).
    this.logger.log(`Manifest cache miss for ${source.url}: ${missReason}`);
    const startTime = Date.now();
    const manifest = await this.analyzer.analyze(html, source);
    const analysisTimeMs = Date.now() - startTime;

    manifest.regionId = regionId;
    manifest.version = await this.manifestStore.getNextVersion(
      regionId,
      source.url,
      source.dataType,
    );
    manifest.structureHash = currentStructureHash;
    await this.manifestStore.save(manifest);

    return {
      manifest,
      fromCache: false,
      structureChanged: comparison.structureChanged,
      analysisTimeMs,
    };
  }

  /**
   * Execute bulk download pipeline.
   * Delegates to BulkDownloadHandler for ZIP/CSV/TSV parsing.
   */
  private async executeBulkDownload<T>(
    source: DataSourceConfig,
    regionId: string,
    onBatch?: BatchCallback<T>,
    pipelineJobId?: string,
    bulkDownloads?: BulkDownloadScope,
  ): Promise<ExtractionResult<T>> {
    this.logger.log(
      `Pipeline started [bulk_download]: ${regionId}/${source.dataType} from ${source.url}`,
    );

    if (!source.bulk) {
      return {
        items: [],
        manifestVersion: 0,
        success: false,
        warnings: [],
        errors: ["bulk_download source missing 'bulk' configuration"],
        extractionTimeMs: 0,
      };
    }

    return this.bulkDownload.execute<T>(
      source,
      regionId,
      onBatch,
      pipelineJobId,
      bulkDownloads,
    );
  }

  /**
   * Execute API ingestion pipeline.
   * Delegates to ApiIngestHandler for paginated REST API requests.
   */
  private async executeApiIngest<T>(
    source: DataSourceConfig,
    regionId: string,
    pipelineJobId?: string,
  ): Promise<ExtractionResult<T>> {
    this.logger.log(
      `Pipeline started [api]: ${regionId}/${source.dataType} from ${source.url}`,
    );

    if (!source.api) {
      return {
        items: [],
        manifestVersion: 0,
        success: false,
        warnings: [],
        errors: ["api source missing 'api' configuration"],
        extractionTimeMs: 0,
      };
    }

    return this.apiIngest.execute<T>(
      source,
      regionId,
      undefined,
      pipelineJobId,
    );
  }

  /**
   * Execute PDF extraction pipeline.
   * Downloads PDF, extracts text, uses AI to produce text extraction rules,
   * then extracts structured data using regex/line-based patterns.
   */
  private async executePdfExtract<T>(
    source: DataSourceConfig,
    regionId: string,
  ): Promise<ExtractionResult<T>> {
    this.logger.log(
      `Pipeline started [pdf]: ${regionId}/${source.dataType} from ${source.url}`,
    );

    // Provide LLM and PDF text extraction as callbacks. Use the
    // binary-safe fetchPdfText path — the old `fetchWithRetry +
    // Buffer.from(content, "binary")` pattern silently mangled real
    // PDF bytes via response.text()'s UTF-8 decode, leaving PDFParse
    // to fail with "Invalid Root reference".
    return this.pdfExtract.execute<T>(
      source,
      regionId,
      this.llm,
      async (url: string) => (await this.extraction.fetchPdfText(url)).text,
    );
  }
}
