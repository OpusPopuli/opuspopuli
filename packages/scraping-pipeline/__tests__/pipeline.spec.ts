import { Logger } from "@nestjs/common";
import { CALIFORNIA_DIGEST_CONFIG } from "./fixtures/california-markers";
import { ExecutionTrackerService } from "../src/pipeline/execution-tracker.service.js";
import { ScrapingPipelineService } from "../src/pipeline/pipeline.service";
import type { StructuralAnalyzerService } from "../src/analysis/structural-analyzer.service";
import type { ManifestStoreService } from "../src/manifest/manifest-store.service";
import type { ManifestExtractorService } from "../src/extraction/manifest-extractor.service";
import type { DomainMapperService } from "../src/mapping/domain-mapper.service";
import type { SelfHealingService } from "../src/healing/self-healing.service";
import type { BulkDownloadHandler } from "../src/handlers/bulk-download.handler";
import type { ApiIngestHandler } from "../src/handlers/api-ingest.handler";
import type { ExtractionProvider } from "@opuspopuli/extraction-provider";
import { computeStructureHash } from "../src/analysis/structure-hasher";
import { manifestConfigHash } from "../src/analysis/structural-analyzer.service";
import {
  DataType,
  type StructuralManifest,
  type DataSourceConfig,
} from "@opuspopuli/common";

const SIMPLE_HTML =
  "<html><body><div class='container'><div class='item'><span class='name'>Test</span></div></div></body></html>";

// Pre-compute the actual structure hash so ManifestComparator.compare returns canReuse=true
const STRUCTURE_HASH = computeStructureHash(SIMPLE_HTML);

function createManifest(
  overrides: Partial<StructuralManifest> = {},
): StructuralManifest {
  return {
    id: "manifest-1",
    regionId: "california",
    sourceUrl: "https://example.com",
    dataType: DataType.PROPOSITIONS,
    version: 1,
    structureHash: STRUCTURE_HASH,
    promptHash: "prompt-hash",
    extractionRules: {
      containerSelector: ".container",
      itemSelector: ".item",
      fieldMappings: [
        {
          fieldName: "name",
          selector: ".name",
          extractionMethod: "text",
          required: true,
        },
      ],
    },
    confidence: 0.8,
    successCount: 5,
    failureCount: 0,
    isActive: true,
    createdAt: new Date(),
    ...overrides,
  };
}

function createSource(
  overrides: Partial<DataSourceConfig> = {},
): DataSourceConfig {
  return {
    url: "https://example.com",
    dataType: DataType.PROPOSITIONS,
    contentGoal: "Extract data",
    ...overrides,
  };
}

describe("ScrapingPipelineService", () => {
  let pipeline: ScrapingPipelineService;
  let mockExtraction: jest.Mocked<ExtractionProvider>;
  let mockAnalyzer: jest.Mocked<StructuralAnalyzerService>;
  let mockStore: jest.Mocked<ManifestStoreService>;
  let mockExtractor: jest.Mocked<ManifestExtractorService>;
  let mockMapper: jest.Mocked<DomainMapperService>;
  let mockHealing: jest.Mocked<SelfHealingService>;
  let mockLinkDiscovery: { discover: jest.Mock };

  beforeEach(() => {
    mockLinkDiscovery = { discover: jest.fn() };
    mockExtraction = {
      fetchWithRetry: jest.fn().mockResolvedValue({
        content: SIMPLE_HTML,
        url: "https://example.com",
        statusCode: 200,
        cached: false,
      }),
    } as unknown as jest.Mocked<ExtractionProvider>;

    mockAnalyzer = {
      analyze: jest.fn().mockResolvedValue(createManifest()),
      getCurrentPromptHash: jest.fn().mockResolvedValue("prompt-hash"),
    } as unknown as jest.Mocked<StructuralAnalyzerService>;

    mockStore = {
      findLatest: jest.fn().mockResolvedValue(createManifest()),
      getNextVersion: jest.fn().mockResolvedValue(2),
      save: jest.fn().mockImplementation(async (m) => m),
      incrementSuccess: jest.fn().mockResolvedValue(undefined),
      incrementFailure: jest.fn().mockResolvedValue(undefined),
      markChecked: jest.fn().mockResolvedValue(undefined),
      stampConfigHash: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<ManifestStoreService>;

    mockExtractor = {
      extract: jest.fn().mockReturnValue({
        items: [{ name: "Test" }],
        success: true,
        warnings: [],
        errors: [],
      }),
    } as unknown as jest.Mocked<ManifestExtractorService>;

    mockMapper = {
      map: jest.fn().mockReturnValue({
        items: [{ externalId: "1", title: "Test" }],
        manifestVersion: 0,
        success: true,
        warnings: [],
        errors: [],
        extractionTimeMs: 1,
      }),
    } as unknown as jest.Mocked<DomainMapperService>;

    mockHealing = {
      evaluate: jest.fn().mockReturnValue({
        shouldHeal: false,
        reason: "Extraction passed validation",
        validation: { valid: true, issues: [] },
      }),
      evaluateMapping: jest.fn().mockReturnValue({
        shouldHeal: false,
        reason: "Mapping losses within tolerance",
        validation: { valid: true, issues: [] },
      }),
    } as unknown as jest.Mocked<SelfHealingService>;

    pipeline = new ScrapingPipelineService(
      { generate: jest.fn() } as any,
      mockExtraction,
      mockAnalyzer,
      mockStore,
      mockExtractor,
      mockMapper,
      mockHealing,
      {} as unknown as BulkDownloadHandler,
      {} as unknown as ApiIngestHandler,
      {} as any,
      {} as any,
      { enrichItems: jest.fn().mockImplementation((r: any) => r) } as any,
      mockLinkDiscovery as any,
      null,
    );
  });

  describe("execute with cached manifest", () => {
    it("should reuse cached manifest when hashes match", async () => {
      const result = await pipeline.execute(createSource(), "california");

      expect(result.success).toBe(true);
      expect(result.items).toHaveLength(1);
      expect(mockAnalyzer.analyze).not.toHaveBeenCalled();
      // Records success with the extracted item count as the drift baseline (#911)
      expect(mockStore.incrementSuccess).toHaveBeenCalledWith("manifest-1", 1);
      expect(mockStore.markChecked).toHaveBeenCalledWith("manifest-1");
    });

    it("stamps a legacy manifest's config hash instead of re-deriving it", async () => {
      const source = createSource();

      await pipeline.execute(source, "california");

      expect(mockAnalyzer.analyze).not.toHaveBeenCalled();
      expect(mockStore.stampConfigHash).toHaveBeenCalledWith(
        "manifest-1",
        manifestConfigHash(source),
      );
    });

    it("still extracts from the cache when the legacy stamp fails", async () => {
      mockStore.stampConfigHash.mockRejectedValue(new Error("db blip"));

      const result = await pipeline.execute(createSource(), "california");

      expect(result.success).toBe(true);
      expect(mockAnalyzer.analyze).not.toHaveBeenCalled();
    });

    it("neither stamps nor re-derives a manifest whose config is current", async () => {
      const source = createSource();
      mockStore.findLatest.mockResolvedValue(
        createManifest({ configHash: manifestConfigHash(source) }),
      );

      await pipeline.execute(source, "california");

      expect(mockAnalyzer.analyze).not.toHaveBeenCalled();
      expect(mockStore.stampConfigHash).not.toHaveBeenCalled();
    });

    it("re-derives when a hint edit changes the config", async () => {
      mockStore.findLatest.mockResolvedValue(
        createManifest({ configHash: manifestConfigHash(createSource()) }),
      );

      await pipeline.execute(
        createSource({ hints: ["title is the committee name"] }),
        "california",
      );

      expect(mockAnalyzer.analyze).toHaveBeenCalled();
      expect(mockStore.stampConfigHash).not.toHaveBeenCalled();
    });

    it("should fetch HTML via extraction provider", async () => {
      await pipeline.execute(createSource(), "california");

      expect(mockExtraction.fetchWithRetry).toHaveBeenCalledWith(
        "https://example.com",
      );
    });

    // #1614: Alameda's Granicus archive takes ~72 s to its first byte, past
    // the provider's 30 s default, so every attempt aborted.
    it("fetches with the source's own timeout when it sets fetchTimeoutMs", async () => {
      await pipeline.execute(
        createSource({ fetchTimeoutMs: 150_000 }),
        "california",
      );

      expect(mockExtraction.fetchWithRetry).toHaveBeenCalledWith(
        "https://example.com",
        { timeout: 150_000 },
      );
    });

    it("should pass source URL as baseUrl to extractor", async () => {
      await pipeline.execute(createSource(), "california");

      expect(mockExtractor.extract).toHaveBeenCalledWith(
        SIMPLE_HTML,
        expect.any(Object),
        "https://example.com",
      );
    });

    it("should set manifestVersion on the result", async () => {
      const result = await pipeline.execute(createSource(), "california");

      expect(result.manifestVersion).toBe(1);
    });
  });

  describe("execute with no existing manifest", () => {
    beforeEach(() => {
      mockStore.findLatest.mockResolvedValue(undefined);
      mockStore.getNextVersion.mockResolvedValue(1);
    });

    it("should run AI analysis when no manifest exists", async () => {
      await pipeline.execute(createSource(), "california");

      expect(mockAnalyzer.analyze).toHaveBeenCalledWith(
        SIMPLE_HTML,
        createSource(),
      );
      expect(mockStore.save).toHaveBeenCalled();
    });

    it("should set version to 1 for first manifest", async () => {
      await pipeline.execute(createSource(), "california");

      const savedManifest = mockStore.save.mock.calls[0][0];
      expect(savedManifest.version).toBe(1);
      expect(savedManifest.regionId).toBe("california");
    });
  });

  describe("self-healing flow", () => {
    it("should re-analyze when healing is triggered", async () => {
      mockHealing.evaluate
        .mockReturnValueOnce({
          shouldHeal: true,
          reason: "Zero items extracted",
          validation: {
            valid: false,
            issues: [{ severity: "error", message: "Zero items extracted" }],
          },
        })
        .mockReturnValueOnce({
          shouldHeal: false,
          reason: "Extraction passed validation",
          validation: { valid: true, issues: [] },
        });

      const newManifest = createManifest({ id: "manifest-2", version: 2 });
      mockAnalyzer.analyze.mockResolvedValue(newManifest);

      await pipeline.execute(createSource(), "california");

      // Should re-analyze
      expect(mockAnalyzer.analyze).toHaveBeenCalled();
      // Should save the new manifest
      expect(mockStore.save).toHaveBeenCalled();
      // Should re-extract with new manifest
      expect(mockExtractor.extract).toHaveBeenCalledTimes(2);
      // Should record success on new manifest with its item count baseline
      expect(mockStore.incrementSuccess).toHaveBeenCalledWith("manifest-2", 1);
    });

    it("should record failure when healing also fails", async () => {
      mockHealing.evaluate
        .mockReturnValueOnce({
          shouldHeal: true,
          reason: "Zero items extracted",
          validation: {
            valid: false,
            issues: [{ severity: "error", message: "Zero items extracted" }],
          },
        })
        .mockReturnValueOnce({
          shouldHeal: true,
          reason: "Still failing",
          validation: {
            valid: false,
            issues: [{ severity: "error", message: "Still zero" }],
          },
        });

      const newManifest = createManifest({ id: "manifest-healed" });
      mockAnalyzer.analyze.mockResolvedValue(newManifest);

      await pipeline.execute(createSource(), "california");

      expect(mockStore.incrementFailure).toHaveBeenCalledWith(
        "manifest-healed",
      );
    });

    it("re-analyzes in-run even in async/worker mode on zero-yield (#911)", async () => {
      // Regression: previously the async path (onManifestMissing wired) only
      // enqueued a background refresh and returned the degraded 0-item result,
      // so a stale cached manifest silently zeroed out meetings until a later
      // sync converged. The pipeline must now heal in the same run.
      const onManifestMissing = jest.fn().mockResolvedValue(undefined);
      pipeline = new ScrapingPipelineService(
        { generate: jest.fn() } as any,
        mockExtraction,
        mockAnalyzer,
        mockStore,
        mockExtractor,
        mockMapper,
        mockHealing,
        {} as unknown as BulkDownloadHandler,
        {} as unknown as ApiIngestHandler,
        {} as any,
        {} as any,
        { enrichItems: jest.fn().mockImplementation((r: any) => r) } as any,
        { discover: jest.fn() } as any,
        onManifestMissing,
      );

      // Cache hit (hashes match) whose stale selectors yield 0 items, then a
      // healthy re-extraction after re-analysis.
      mockHealing.evaluate
        .mockReturnValueOnce({
          shouldHeal: true,
          reason: "Zero items extracted",
          validation: {
            valid: false,
            issues: [{ severity: "error", message: "Zero items extracted" }],
          },
        })
        .mockReturnValueOnce({
          shouldHeal: false,
          reason: "Extraction passed validation",
          validation: { valid: true, issues: [] },
        });
      mockExtractor.extract
        .mockReturnValueOnce({
          items: [],
          success: false,
          warnings: [],
          errors: [],
        })
        .mockReturnValueOnce({
          items: [{ name: "Recovered" }],
          success: true,
          warnings: [],
          errors: [],
        });
      mockAnalyzer.analyze.mockResolvedValue(
        createManifest({ id: "manifest-2", version: 2 }),
      );

      await pipeline.execute(createSource(), "california");

      // Healed in-run: re-analyzed and re-extracted rather than deferring.
      expect(mockAnalyzer.analyze).toHaveBeenCalledTimes(1);
      expect(mockExtractor.extract).toHaveBeenCalledTimes(2);
      expect(mockStore.incrementSuccess).toHaveBeenCalledWith("manifest-2", 1);
    });

    it("passes the stored lastItemCount as the drift baseline (#911)", async () => {
      mockStore.findLatest.mockResolvedValue(
        createManifest({ lastItemCount: 13 }),
      );

      await pipeline.execute(createSource(), "california");

      expect(mockHealing.evaluate).toHaveBeenCalledWith(
        expect.any(Object),
        expect.any(Object),
        13,
      );
    });
  });

  describe("manifest version increment", () => {
    it("should increment version when re-deriving manifest", async () => {
      const existingManifest = createManifest({
        version: 3,
        structureHash: "old-hash",
      });
      mockStore.findLatest.mockResolvedValue(existingManifest);
      // New version comes from getNextVersion (MAX across all rows), not
      // from the active manifest's version + 1.
      mockStore.getNextVersion.mockResolvedValue(4);

      // Force cache miss by changing prompt hash
      mockAnalyzer.getCurrentPromptHash.mockResolvedValue("different-prompt");

      await pipeline.execute(createSource(), "california");

      const savedManifest = mockStore.save.mock.calls[0][0];
      expect(savedManifest.version).toBe(4);
    });
  });

  describe("sourceType routing", () => {
    let mockBulkDownload: jest.Mocked<BulkDownloadHandler>;
    let mockApiIngest: jest.Mocked<ApiIngestHandler>;

    beforeEach(() => {
      mockBulkDownload = {
        execute: jest.fn().mockResolvedValue({
          items: [{ committeeId: "C001" }],
          manifestVersion: 0,
          success: true,
          warnings: [],
          errors: [],
          extractionTimeMs: 50,
        }),
      } as unknown as jest.Mocked<BulkDownloadHandler>;

      mockApiIngest = {
        execute: jest.fn().mockResolvedValue({
          items: [{ committeeId: "C002" }],
          manifestVersion: 0,
          success: true,
          warnings: [],
          errors: [],
          extractionTimeMs: 50,
        }),
      } as unknown as jest.Mocked<ApiIngestHandler>;

      pipeline = new ScrapingPipelineService(
        { generate: jest.fn() } as any,
        mockExtraction,
        mockAnalyzer,
        mockStore,
        mockExtractor,
        mockMapper,
        mockHealing,
        mockBulkDownload,
        mockApiIngest,
        {} as any,
        {} as any,
        { enrichItems: jest.fn().mockImplementation((r: any) => r) } as any,
        { discover: jest.fn() } as any,
        null,
      );
    });

    it("hands the caller's download scope to the bulk handler (D4)", async () => {
      const source = createSource({
        sourceType: "bulk_download",
        bulk: { format: "csv", columnMappings: { CMTE_ID: "committeeId" } },
      });
      const bulkDownloads = {
        acquire: jest.fn(),
        close: jest.fn(),
        startedAt: new Date(),
      };

      await pipeline.execute(source, "california", undefined, "job-1", {
        bulkDownloads,
      });

      expect(mockBulkDownload.execute).toHaveBeenCalledWith(
        source,
        "california",
        undefined,
        "job-1",
        bulkDownloads,
      );
    });

    it("should route sourceType: 'bulk_download' to BulkDownloadHandler", async () => {
      const source = createSource({
        sourceType: "bulk_download",
        bulk: {
          format: "csv",
          columnMappings: { CMTE_ID: "committeeId" },
        },
      });

      const result = await pipeline.execute(source, "california");

      expect(mockBulkDownload.execute).toHaveBeenCalledWith(
        source,
        "california",
        undefined,
        undefined,
        undefined,
      );
      expect(result.success).toBe(true);
      expect(result.items).toHaveLength(1);
      // Should NOT call extraction provider or analyzer
      expect(mockExtraction.fetchWithRetry).not.toHaveBeenCalled();
      expect(mockAnalyzer.analyze).not.toHaveBeenCalled();
    });

    it("should route sourceType: 'api' to ApiIngestHandler", async () => {
      const source = createSource({
        sourceType: "api",
        api: {
          resultsPath: "results",
          pagination: { type: "cursor", limit: 100 },
        },
      });

      const result = await pipeline.execute(source, "california");

      expect(mockApiIngest.execute).toHaveBeenCalledWith(
        source,
        "california",
        undefined,
        undefined,
      );
      expect(result.success).toBe(true);
      expect(result.items).toHaveLength(1);
      expect(mockExtraction.fetchWithRetry).not.toHaveBeenCalled();
    });

    it("should route sourceType: undefined to HTML scraping pipeline", async () => {
      const source = createSource(); // no sourceType

      await pipeline.execute(source, "california");

      expect(mockExtraction.fetchWithRetry).toHaveBeenCalled();
      expect(mockBulkDownload.execute).not.toHaveBeenCalled();
      expect(mockApiIngest.execute).not.toHaveBeenCalled();
    });

    it("should return error when bulk_download source missing 'bulk' config", async () => {
      const source = createSource({ sourceType: "bulk_download" });
      // Remove bulk config
      delete source.bulk;

      const result = await pipeline.execute(source, "california");

      expect(result.success).toBe(false);
      expect(result.errors).toEqual(
        expect.arrayContaining([
          expect.stringContaining("missing 'bulk' configuration"),
        ]),
      );
      expect(mockBulkDownload.execute).not.toHaveBeenCalled();
    });

    it("should return error when api source missing 'api' config", async () => {
      const source = createSource({ sourceType: "api" });
      // Remove api config
      delete source.api;

      const result = await pipeline.execute(source, "california");

      expect(result.success).toBe(false);
      expect(result.errors).toEqual(
        expect.arrayContaining([
          expect.stringContaining("missing 'api' configuration"),
        ]),
      );
      expect(mockApiIngest.execute).not.toHaveBeenCalled();
    });
  });

  describe("mapping-aware self-healing (#966 W1)", () => {
    it("re-analyzes once when domain mapping rejects a majority of items", async () => {
      // Extraction looks healthy both times…
      mockHealing.evaluate.mockReturnValue({
        shouldHeal: false,
        reason: "Extraction passed validation",
        validation: { valid: true, issues: [] },
      });
      // …but mapping rejects everything on the first pass.
      (mockHealing.evaluateMapping as jest.Mock)
        .mockReturnValueOnce({
          shouldHeal: true,
          reason: "Domain mapping rejected 100% of extracted items",
          validation: {
            valid: false,
            issues: [{ severity: "error", message: "mapping loss" }],
          },
        })
        .mockReturnValue({
          shouldHeal: false,
          reason: "Mapping losses within tolerance",
          validation: { valid: true, issues: [] },
        });
      (mockMapper.map as jest.Mock)
        .mockReturnValueOnce({
          items: [],
          manifestVersion: 0,
          success: false,
          warnings: [],
          errors: [],
          extractionTimeMs: 1,
          selectorFailures: [
            { kind: "schema_reject", missRatio: 1, message: "rejected" },
          ],
        })
        .mockReturnValueOnce({
          items: [{ id: "fixed" }],
          manifestVersion: 0,
          success: true,
          warnings: [],
          errors: [],
          extractionTimeMs: 1,
        });

      const newManifest = createManifest({ id: "manifest-2", version: 2 });
      mockAnalyzer.analyze.mockResolvedValue(newManifest);

      const result = await pipeline.execute(createSource(), "california");

      // Healed via re-analysis and kept the better (remapped) outcome
      expect(mockAnalyzer.analyze).toHaveBeenCalled();
      expect(mockExtractor.extract).toHaveBeenCalledTimes(2);
      expect(result.items).toEqual([{ id: "fixed" }]);
    });

    it("carries the healed pass's detail-plan prompt onto the result (#1644)", async () => {
      mockHealing.evaluate.mockReturnValue({
        shouldHeal: false,
        reason: "Extraction passed validation",
        validation: { valid: true, issues: [] },
      });
      (mockHealing.evaluateMapping as jest.Mock)
        .mockReturnValueOnce({
          shouldHeal: true,
          reason: "Domain mapping rejected 100% of extracted items",
          validation: {
            valid: false,
            issues: [{ severity: "error", message: "mapping loss" }],
          },
        })
        .mockReturnValue({
          shouldHeal: false,
          reason: "Mapping losses within tolerance",
          validation: { valid: true, issues: [] },
        });
      // The heal's re-extraction is what the crawler enriched, so its raw
      // result is the one carrying the prompt. The mapper never sees it.
      mockExtractor.extract
        .mockReturnValueOnce({
          items: [{ name: "Test" }],
          success: true,
          warnings: [],
          errors: [],
        })
        .mockReturnValueOnce({
          items: [{ name: "Test" }],
          success: true,
          warnings: [],
          errors: [],
          promptHash: "e".repeat(64),
          promptVersion: "v1",
        });
      const mapped = (items: unknown[]) => ({
        items,
        manifestVersion: 0,
        success: items.length > 0,
        warnings: [],
        errors: [],
        extractionTimeMs: 1,
      });
      (mockMapper.map as jest.Mock)
        .mockReturnValueOnce(mapped([]))
        .mockReturnValueOnce(mapped([{ id: "fixed" }]));
      mockAnalyzer.analyze.mockResolvedValue(
        createManifest({ id: "manifest-2", version: 2 }),
      );

      const result = await pipeline.execute(createSource(), "california");

      expect(result.items).toEqual([{ id: "fixed" }]);
      expect(result.promptHash).toBe("e".repeat(64));
      expect(result.promptVersion).toBe("v1");
    });

    it("keeps the original result when the mapping-heal remap is not better", async () => {
      mockHealing.evaluate.mockReturnValue({
        shouldHeal: false,
        reason: "Extraction passed validation",
        validation: { valid: true, issues: [] },
      });
      (mockHealing.evaluateMapping as jest.Mock).mockReturnValueOnce({
        shouldHeal: true,
        reason: "Domain mapping rejected 100% of extracted items",
        validation: {
          valid: false,
          issues: [{ severity: "error", message: "mapping loss" }],
        },
      });
      const emptyMapped = {
        items: [],
        manifestVersion: 0,
        success: false,
        warnings: [],
        errors: [],
        extractionTimeMs: 1,
      };
      (mockMapper.map as jest.Mock)
        .mockReturnValueOnce({
          ...emptyMapped,
          selectorFailures: [
            { kind: "schema_reject", missRatio: 1, message: "rejected" },
          ],
        })
        .mockReturnValueOnce(emptyMapped);

      const newManifest = createManifest({ id: "manifest-2", version: 2 });
      mockAnalyzer.analyze.mockResolvedValue(newManifest);

      const result = await pipeline.execute(createSource(), "california");

      expect(result.items).toEqual([]);
      // Original manifest version retained — the failed heal didn't win
      expect(result.manifestVersion).toBe(1);
    });
  });

  describe("a heal whose re-analysis fails (meetings-phase-b.md review)", () => {
    const partial = {
      items: [{ id: "kept-1" }, { id: "kept-2" }],
      manifestVersion: 0,
      success: true,
      warnings: [],
      errors: [],
      extractionTimeMs: 1,
      selectorFailures: [
        { kind: "schema_reject" as const, missRatio: 0.6, message: "rejected" },
      ],
    };

    it("keeps the partial result the mapping heal was trying to improve", async () => {
      (mockHealing.evaluateMapping as jest.Mock).mockReturnValueOnce({
        shouldHeal: true,
        reason: "Domain mapping rejected 60% of extracted items",
        validation: { valid: false, issues: [] },
      });
      (mockMapper.map as jest.Mock).mockReturnValueOnce(partial);
      mockAnalyzer.analyze.mockRejectedValue(
        new Error(
          "LLM output does not name the representatives fields externalId",
        ),
      );

      const result = await pipeline.execute(createSource(), "california");

      expect(result.items).toEqual(partial.items);
      expect(result.manifestVersion).toBe(1);
      expect(
        result.warnings.some((w) => w.includes("Self-heal re-analysis failed")),
      ).toBe(true);
      expect(mockStore.save).not.toHaveBeenCalled();
    });

    it("does not fail the source when the pre-mapping heal cannot re-analyse", async () => {
      mockHealing.evaluate.mockReturnValueOnce({
        shouldHeal: true,
        reason: "Manifest does not name the meetings fields scheduledAt",
        validation: { valid: false, issues: [] },
      });
      mockAnalyzer.analyze.mockRejectedValue(new Error("contract"));

      const result = await pipeline.execute(createSource(), "california");

      expect(result.manifestVersion).toBe(1);
      expect(result.items).toEqual([{ externalId: "1", title: "Test" }]);
      expect(mockStore.save).not.toHaveBeenCalled();
      // The stale extraction is mapped, carrying the warning that the heal
      // could not run.
      const mappedRaw = (mockMapper.map as jest.Mock).mock.calls[0][0];
      expect(mappedRaw.items).toEqual([{ name: "Test" }]);
      expect(
        mappedRaw.warnings.some((w: string) =>
          w.includes("Self-heal re-analysis failed"),
        ),
      ).toBe(true);
    });
  });

  describe("dateQueryParams (meetings-phase-b.md step 2)", () => {
    const SENATE = "https://www.senate.ca.gov/calendar?committeeHearings=1";

    it("fetches the windowed URL but keys the manifest by the source URL", async () => {
      await pipeline.execute(
        createSource({
          url: SENATE,
          dataType: DataType.MEETINGS,
          timezone: "America/Los_Angeles",
          dateQueryParams: { startDate: "-30d", endDate: "+60d" },
        }),
        "california",
      );

      const fetched = new URL(mockExtraction.fetchWithRetry.mock.calls[0][0]);
      expect(fetched.searchParams.get("startDate")).toMatch(
        /^\d{4}-\d{2}-\d{2}$/,
      );
      expect(fetched.searchParams.get("endDate")).toMatch(
        /^\d{4}-\d{2}-\d{2}$/,
      );
      expect(mockStore.findLatest).toHaveBeenCalledWith(
        "california",
        SENATE,
        DataType.MEETINGS,
      );
    });

    it("analyses the fetch URL and saves the manifest under the source URL", async () => {
      const fetchUrl = `${SENATE}&startDate=2026-10-01&endDate=2026-12-30`;
      await pipeline.performManifestAnalysis(
        "california",
        SENATE,
        DataType.MEETINGS,
        "goal",
        undefined,
        undefined,
        fetchUrl,
      );

      expect(mockExtraction.fetchWithRetry).toHaveBeenCalledWith(fetchUrl);
      expect(mockAnalyzer.analyze.mock.calls[0][1].url).toBe(SENATE);
    });

    it("refuses a fetch URL on another host", async () => {
      await expect(
        pipeline.performManifestAnalysis(
          "california",
          SENATE,
          DataType.MEETINGS,
          "goal",
          undefined,
          undefined,
          "http://169.254.169.254/latest/meta-data/",
        ),
      ).rejects.toThrow("is not the page of source");
      expect(mockExtraction.fetchWithRetry).not.toHaveBeenCalled();
    });
  });

  describe("linkDiscovery routing (#1164)", () => {
    const LEAF_A = "https://example.com/elections/nov-2026-measures";
    const LEAF_B = "https://example.com/elections/jun-2026-measures";

    function linkDiscoverySource(): DataSourceConfig {
      return createSource({
        linkDiscovery: {
          steps: [{ textPattern: "Measures", select: "all" }],
        },
      });
    }

    it("carries a leaf's detail-plan prompt onto the aggregate (#1644)", async () => {
      mockLinkDiscovery.discover.mockResolvedValue({
        leafUrls: [LEAF_A, LEAF_B],
        warnings: [],
        errors: [],
      });
      mockStore.findLatest.mockImplementation(async (_r, sourceUrl) =>
        createManifest({ sourceUrl: sourceUrl as string }),
      );
      const leaf = (externalId: string, prompt = {}) => ({
        items: [{ externalId, title: externalId }],
        manifestVersion: 0,
        success: true,
        warnings: [],
        errors: [],
        extractionTimeMs: 1,
        ...prompt,
      });
      (mockMapper.map as jest.Mock)
        .mockReturnValueOnce(
          leaf("measure-a", {
            promptHash: "h".repeat(64),
            promptVersion: "v1",
          }),
        )
        .mockReturnValueOnce(leaf("measure-b"));

      const result = await pipeline.execute(
        linkDiscoverySource(),
        "california",
      );

      // The second leaf declared its fields or sent no prompt; the first
      // leaf's prompt still names the run's.
      expect(result.promptHash).toBe("h".repeat(64));
      expect(result.promptVersion).toBe("v1");
    });

    it("fetches each leaf with the source's fetchTimeoutMs (#1614)", async () => {
      mockLinkDiscovery.discover.mockResolvedValue({
        leafUrls: [LEAF_A],
        warnings: [],
        errors: [],
      });
      mockStore.findLatest.mockImplementation(async (_r, sourceUrl) =>
        createManifest({ sourceUrl: sourceUrl as string }),
      );
      (mockMapper.map as jest.Mock).mockReturnValueOnce({
        items: [{ externalId: "measure-a", title: "A" }],
        manifestVersion: 0,
        success: true,
        warnings: [],
        errors: [],
        extractionTimeMs: 1,
      });

      await pipeline.execute(
        { ...linkDiscoverySource(), fetchTimeoutMs: 120_000 },
        "california",
      );

      expect(mockExtraction.fetchWithRetry).toHaveBeenCalledWith(LEAF_A, {
        timeout: 120_000,
      });
    });

    it("runs the pipeline once per discovered leaf and aggregates items", async () => {
      mockLinkDiscovery.discover.mockResolvedValue({
        leafUrls: [LEAF_A, LEAF_B],
        warnings: ["step 1: no matching links on https://example.com/old"],
        errors: [],
      });
      // Manifests resolve per leaf URL — return a cache hit for each.
      mockStore.findLatest.mockImplementation(async (_r, sourceUrl) =>
        createManifest({ sourceUrl: sourceUrl as string }),
      );
      (mockMapper.map as jest.Mock)
        .mockReturnValueOnce({
          items: [{ externalId: "measure-a", title: "A" }],
          manifestVersion: 0,
          success: true,
          warnings: [],
          errors: [],
          extractionTimeMs: 1,
        })
        .mockReturnValueOnce({
          items: [{ externalId: "measure-b", title: "B" }],
          manifestVersion: 0,
          success: true,
          warnings: [],
          errors: [],
          extractionTimeMs: 1,
        });

      const result = await pipeline.execute(
        linkDiscoverySource(),
        "california",
      );

      expect(result.success).toBe(true);
      expect(result.items).toHaveLength(2);
      // Discovery warnings surface on the aggregate result
      expect(result.warnings.some((w) => w.includes("no matching links"))).toBe(
        true,
      );
      // Each leaf was fetched and its manifest looked up under the LEAF url,
      // not the hub url — per-leaf manifest keying.
      expect(mockExtraction.fetchWithRetry).toHaveBeenCalledWith(LEAF_A);
      expect(mockExtraction.fetchWithRetry).toHaveBeenCalledWith(LEAF_B);
      expect(mockStore.findLatest).toHaveBeenCalledWith(
        "california",
        LEAF_A,
        DataType.PROPOSITIONS,
      );
      expect(mockStore.findLatest).toHaveBeenCalledWith(
        "california",
        LEAF_B,
        DataType.PROPOSITIONS,
      );
    });

    it("fails the source loudly when discovery errors (staleness alarm)", async () => {
      mockLinkDiscovery.discover.mockResolvedValue({
        leafUrls: [],
        warnings: [],
        errors: [
          'linkDiscovery step 1 ("Measures") matched no links on any of 1 page(s)',
        ],
      });

      const result = await pipeline.execute(
        linkDiscoverySource(),
        "california",
      );

      expect(result.success).toBe(false);
      expect(result.items).toEqual([]);
      expect(result.errors[0]).toContain("matched no links");
      // No extraction was attempted
      expect(mockExtractor.extract).not.toHaveBeenCalled();
    });

    it("propagates pendingManifestAnalysis when a leaf hits a cold manifest miss", async () => {
      const onManifestMissing = jest.fn().mockResolvedValue(undefined);
      pipeline = new ScrapingPipelineService(
        { generate: jest.fn() } as any,
        mockExtraction,
        mockAnalyzer,
        mockStore,
        mockExtractor,
        mockMapper,
        mockHealing,
        {} as unknown as BulkDownloadHandler,
        {} as unknown as ApiIngestHandler,
        {} as any,
        {} as any,
        { enrichItems: jest.fn().mockImplementation((r: any) => r) } as any,
        mockLinkDiscovery as any,
        onManifestMissing,
      );
      mockLinkDiscovery.discover.mockResolvedValue({
        leafUrls: [LEAF_A],
        warnings: [],
        errors: [],
      });
      // Cold miss on the (new-cycle) leaf: no stored manifest yet.
      mockStore.findLatest.mockResolvedValue(undefined);

      const result = await pipeline.execute(
        linkDiscoverySource(),
        "california",
      );

      expect(result.success).toBe(true);
      expect(result.items).toEqual([]);
      expect(result.pendingManifestAnalysis).toBe(true);
      // Analysis was enqueued for the leaf URL, not the hub URL.
      expect(onManifestMissing).toHaveBeenCalledWith(
        expect.objectContaining({ sourceUrl: LEAF_A }),
      );
    });

    it("keeps other leaves' items when one leaf throws", async () => {
      // A leaf taken down mid-cycle must not discard the measures already
      // extracted from its siblings — the discovery walk soft-fails per page
      // and execution has to match it.
      mockLinkDiscovery.discover.mockResolvedValue({
        leafUrls: [LEAF_A, LEAF_B],
        warnings: [],
        errors: [],
      });
      mockStore.findLatest.mockImplementation(async (_r, sourceUrl) =>
        createManifest({ sourceUrl: sourceUrl as string }),
      );
      (mockExtraction.fetchWithRetry as jest.Mock).mockImplementation(
        async (url: string) => {
          if (url === LEAF_A) throw new Error("HTTP 404");
          return {
            content: SIMPLE_HTML,
            url,
            statusCode: 200,
            cached: false,
          };
        },
      );

      const result = await pipeline.execute(
        linkDiscoverySource(),
        "california",
      );

      // LEAF_B still contributed.
      expect(result.items).toHaveLength(1);
      expect(result.success).toBe(false);
      expect(result.errors.some((e) => e.includes("HTTP 404"))).toBe(true);
      expect(result.errors.some((e) => e.includes(LEAF_A))).toBe(true);
    });

    it("does not consult link discovery for plain html_scrape sources", async () => {
      await pipeline.execute(createSource(), "california");
      expect(mockLinkDiscovery.discover).not.toHaveBeenCalled();
    });
  });

  describe("execution tracking (#1280)", () => {
    function createRepo() {
      return {
        findExecution: jest.fn().mockResolvedValue(null),
        createExecution: jest.fn().mockResolvedValue({ id: "exec-1" }),
        updateExecutionStatus: jest.fn().mockResolvedValue(undefined),
        findAppliedBatches: jest.fn().mockResolvedValue([]),
        createBatch: jest.fn().mockResolvedValue(undefined),
        finalizeExecution: jest.fn().mockResolvedValue(undefined),
      };
    }

    function createPipeline(
      repo: ReturnType<typeof createRepo> | null,
      enrichItems: jest.Mock = jest.fn().mockImplementation((r: any) => r),
    ) {
      const tracker = new ExecutionTrackerService(repo as never);
      return new ScrapingPipelineService(
        { generate: jest.fn() } as any,
        mockExtraction,
        mockAnalyzer,
        mockStore,
        mockExtractor,
        mockMapper,
        mockHealing,
        {} as unknown as BulkDownloadHandler,
        {} as unknown as ApiIngestHandler,
        {} as any,
        {} as any,
        { enrichItems } as any,
        mockLinkDiscovery as any,
        null,
        tracker,
      );
    }

    it("records a run for an html_scrape source", async () => {
      // Before #1280 no html_scrape run was ever recorded — beginSession was
      // called only from the api-ingest and bulk-download handlers, which is
      // why propositions, meetings and bills had zero executions on record.
      const repo = createRepo();

      await createPipeline(repo).execute(createSource(), "california");

      expect(repo.createExecution).toHaveBeenCalledWith(
        expect.objectContaining({
          regionId: "california",
          dataType: "propositions",
        }),
      );
    });

    it("stamps the producing run onto the result", async () => {
      const repo = createRepo();

      const result = await createPipeline(repo).execute(
        createSource(),
        "california",
      );

      // This id is what lets a row point back at the run that produced it.
      expect(result.executionId).toBe("exec-1");
    });

    it("finalizes the run with its item count", async () => {
      const repo = createRepo();

      const result = await createPipeline(repo).execute(
        createSource(),
        "california",
      );

      expect(repo.finalizeExecution).toHaveBeenCalledWith(
        "exec-1",
        true,
        expect.objectContaining({ itemsExtracted: result.items.length }),
      );
    });

    it("records the prompt behind a derived detail plan on the run (#1644)", async () => {
      const repo = createRepo();
      mockExtractor.extract.mockReturnValueOnce({
        items: [{ name: "Test", detailUrl: "https://example.com/1" }],
        success: true,
        warnings: [],
        errors: [],
      });
      // The crawler puts the prompt on the RAW result; the mapper never sees
      // it, so it must survive mapping to reach the execution row.
      const enrichItems = jest.fn().mockImplementation((r: any) => ({
        ...r,
        promptHash: "f".repeat(64),
        promptVersion: "v1",
      }));

      const result = await createPipeline(repo, enrichItems).execute(
        createSource(),
        "california",
      );

      expect(enrichItems).toHaveBeenCalled();
      expect(result.promptHash).toBe("f".repeat(64));
      expect(repo.finalizeExecution).toHaveBeenCalledWith(
        "exec-1",
        true,
        expect.objectContaining({
          promptHash: "f".repeat(64),
          promptVersion: "v1",
        }),
      );
    });

    it("records no prompt for a run that sent none", async () => {
      const repo = createRepo();

      await createPipeline(repo).execute(createSource(), "california");

      const stats = repo.finalizeExecution.mock.calls[0][2];
      expect(stats).not.toHaveProperty("promptHash");
      expect(stats).not.toHaveProperty("promptVersion");
    });

    it("records a run that has no pipelineJobId", async () => {
      const repo = createRepo();

      await createPipeline(repo).execute(createSource(), "california");

      // A cron-triggered sync carries no job row. Recording nothing is what
      // made those runs invisible; the run is recorded with a null job id and
      // only loses resume, which keys on (job, source).
      expect(repo.createExecution).toHaveBeenCalledWith(
        expect.objectContaining({ pipelineJobId: null }),
      );
    });

    it("stamps every item with the run that produced it", async () => {
      const repo = createRepo();

      const result = await createPipeline(repo).execute(
        createSource(),
        "california",
      );

      // Per item, not per source: fetchByDataType merges the items of several
      // sources into one array, so per-source attribution would be lost in the
      // merge and a row from the AG initiatives page would be
      // indistinguishable from one off a county registrar.
      expect(result.items.length).toBeGreaterThan(0);
      for (const item of result.items) {
        expect((item as Record<string, unknown>).pipelineExecutionId).toBe(
          "exec-1",
        );
      }
    });

    it("leaves items unstamped when tracking is unavailable", async () => {
      const result = await createPipeline(null).execute(
        createSource(),
        "california",
      );

      for (const item of result.items) {
        expect(
          (item as Record<string, unknown>).pipelineExecutionId,
        ).toBeUndefined();
      }
    });

    it("leaves the result unstamped when tracking is unavailable", async () => {
      const result = await createPipeline(null).execute(
        createSource(),
        "california",
      );

      // Null is honest. A fabricated reference would be indistinguishable from
      // a real one.
      expect(result.executionId).toBeUndefined();
      expect(result.items.length).toBeGreaterThan(0);
    });
  });
});

/**
 * #1219. Choosing a `staticManifest` silently disabled detail-page and PDF
 * enrichment: `executeStaticManifest` extracted and returned before Stage 3.5.
 *
 * That is a config decision about SELECTORS quietly changing which pipeline
 * STAGES run. Pinning the California AG manifest fixed its extraction (46/46
 * items, correct titles) and simultaneously stopped it fetching the 44
 * Attorney General summaries that were the entire point of pinning it.
 *
 * Nothing errored. The run got FASTER — 3 seconds instead of 44 — which is
 * exactly what a silently skipped stage looks like from outside.
 */
describe("staticManifest enrichment (#1219)", () => {
  const html = `<table class="views-table"><tbody>
    <tr><td class="id">26-0004</td><td class="s"><a href="/ts.pdf">T&amp;S</a></td></tr>
  </tbody></table>`;

  const staticSource = {
    url: "https://oag.ca.gov/initiatives/active-measures",
    dataType: "propositions",
    staticManifest: {
      containerSelector: "table.views-table tbody",
      itemSelector: "tr",
      fieldMappings: [
        {
          fieldName: "externalId",
          selector: "td.id",
          extractionMethod: "text",
          required: true,
        },
        {
          fieldName: "summaryUrl",
          selector: "td.s a",
          extractionMethod: "attribute",
          attribute: "href",
          required: false,
        },
      ],
    },
  } as never;

  const build = (
    enrichItems: jest.Mock,
    enrichSummaries: jest.Mock = jest
      .fn()
      .mockImplementation((r: unknown) => r),
    mapper: { map: jest.Mock } = {
      map: jest.fn().mockImplementation((r: unknown) => r),
    },
  ) => {
    const extractor = {
      extract: jest.fn().mockReturnValue({
        // Both URLs, as the real AG rows carry: detailUrl feeds fullText,
        // summaryUrl feeds summary. They drive different enrichment stages.
        items: [
          {
            externalId: "26-0004",
            detailUrl: "/measure.pdf",
            summaryUrl: "/ts.pdf",
          },
        ],
        warnings: [],
        errors: [],
      }),
    };
    const crawler: Record<string, unknown> = { enrichItems, enrichSummaries };
    return new ScrapingPipelineService(
      { generate: jest.fn() } as never,
      {
        fetchWithRetry: jest.fn().mockResolvedValue({ content: html }),
      } as never,
      { analyze: jest.fn() } as never,
      { findActive: jest.fn(), save: jest.fn() } as never,
      extractor as never,
      mapper as never,
      { evaluate: jest.fn().mockReturnValue({ shouldHeal: false }) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      crawler as never,
      { discover: jest.fn() } as never,
      null as never,
    );
  };

  it("carries the detail-plan prompt through the static path's mapping (#1644)", async () => {
    const enrichItems = jest.fn().mockImplementation((r: object) => ({
      ...r,
      promptHash: "b".repeat(64),
      promptVersion: "v1",
    }));
    // A mapper that, like the real one, builds a fresh result from the rows.
    const mapper = {
      map: jest.fn().mockReturnValue({
        items: [{ externalId: "26-0004" }],
        manifestVersion: 0,
        success: true,
        warnings: [],
        errors: [],
        extractionTimeMs: 1,
      }),
    };

    const result = await build(enrichItems, undefined, mapper).execute(
      staticSource,
      "california",
    );

    expect(result.promptHash).toBe("b".repeat(64));
    expect(result.promptVersion).toBe("v1");
  });

  it("runs detail enrichment on the static path, not only the AI path", async () => {
    const enrichItems = jest.fn().mockImplementation((r: unknown) => r);
    const pipeline = build(enrichItems);

    await pipeline.execute(staticSource, "california");

    // The regression: this was never called, so summaryUrl was extracted and
    // then nothing ever fetched it.
    expect(enrichItems).toHaveBeenCalled();
  });

  it("still returns the extracted items", async () => {
    const pipeline = build(jest.fn().mockImplementation((r: unknown) => r));

    const result = await pipeline.execute(staticSource, "california");

    expect(result.items).toHaveLength(1);
  });

  /**
   * The specific stage that was lost. summaryUrl is extracted by the static
   * manifest and means nothing unless something fetches it.
   */
  it("fetches the AG summary PDFs on the static path", async () => {
    const enrichSummaries = jest.fn().mockImplementation((r: unknown) => r);
    const pipeline = build(
      jest.fn().mockImplementation((r: unknown) => r),
      enrichSummaries,
    );

    await pipeline.execute(staticSource, "california");

    expect(enrichSummaries).toHaveBeenCalled();
  });

  /**
   * The same defect one stage later, found 2026-10-12.
   *
   * `executeStaticManifest` ended `return rawResult as unknown as
   * ExtractionResult<T>`, and that cast was false — `rawResult` holds raw
   * records, not domain objects. So a staticManifest silently disabled Stage 4
   * as well, costing Zod validation, `cleanPropositionTitle`, the #1219
   * summary-echo lint, and `sourceUrl: record.sourceUrl ?? record.detailUrl`
   * — the only place `sourceUrl` is derived. That is why every static source
   * left `source_url` null: all 15 Sonoma measures, and the two California
   * initiatives that appear on the AG list but never on the SoS one.
   */
  it("runs domain mapping on the static path, not only the AI path", async () => {
    const map = jest.fn().mockImplementation((raw: { items: unknown[] }) => ({
      // A mapper that transforms, so passing the raw result straight through
      // cannot masquerade as success — which is what the identity mapper the
      // other tests use would allow.
      items: raw.items.map((item) => ({
        ...(item as Record<string, unknown>),
        sourceUrl: (item as Record<string, unknown>).detailUrl,
        mapped: true,
      })),
      warnings: [],
      errors: [],
    }));

    const pipeline = build(
      jest.fn().mockImplementation((r: unknown) => r),
      jest.fn().mockImplementation((r: unknown) => r),
      { map },
    );

    const result = await pipeline.execute(staticSource, "california");

    expect(map).toHaveBeenCalled();
    const item = result.items[0] as Record<string, unknown>;
    expect(item.mapped).toBe(true);
    // The field the real mapper derives, and the reason this matters.
    expect(item.sourceUrl).toBe("/measure.pdf");
  });

  /**
   * Mapping is Zod, and `.parse()` drops every key the domain schema does not
   * declare — `sourceVersionId` among them. The detail crawler stamps that id
   * PER ITEM at the fetch (#1306), before mapping, so adding the mapping call
   * above would otherwise have thrown it away: the id gets computed, archives
   * the bytes, and then vanishes one stage later.
   *
   * That is not hypothetical. Before this, the static path preserved the id by
   * accident — by skipping mapping — and it is where California's 45 archived
   * initiative references came from. Mapping without re-attaching would have
   * nulled all 45 on their next sync.
   */
  it("carries each item's sourceVersionId across the mapping boundary", async () => {
    // A real mapper's output: schema-shaped, with sourceVersionId gone.
    const map = jest.fn().mockImplementation((raw: { items: unknown[] }) => ({
      items: raw.items.map((item) => ({
        externalId: (item as Record<string, unknown>).externalId,
        title: "mapped",
      })),
      warnings: [],
      errors: [],
    }));

    // The crawler stamps the id on the raw item, as the real one does.
    const enrichItems = jest
      .fn()
      .mockImplementation((r: { items: Record<string, unknown>[] }) => {
        r.items[0].sourceVersionId = "sv-from-this-items-own-pdf";
        return r;
      });

    const pipeline = build(
      enrichItems,
      jest.fn().mockImplementation((r: unknown) => r),
      { map },
    );

    const result = await pipeline.execute(staticSource, "california");

    expect((result.items[0] as Record<string, unknown>).sourceVersionId).toBe(
      "sv-from-this-items-own-pdf",
    );
  });

  it("reports rows the domain mapping dropped instead of counting quietly", async () => {
    // A mapper that rejects everything is what a schema-invalidating config
    // change looks like. The count alone would read as a healthy small run.
    const map = jest
      .fn()
      .mockReturnValue({ items: [], warnings: [], errors: [] });
    const log = jest
      .spyOn(Logger.prototype, "log")
      .mockImplementation(() => {});

    try {
      const pipeline = build(
        jest.fn().mockImplementation((r: unknown) => r),
        jest.fn().mockImplementation((r: unknown) => r),
        { map },
      );

      const result = await pipeline.execute(staticSource, "california");

      expect(result.items).toHaveLength(0);
      const line = log.mock.calls
        .map((c) => c[0])
        .filter((a): a is string => typeof a === "string")
        .find((a) => a.includes("[static]"));
      expect(line).toContain("1 of 1 dropped by domain mapping");
    } finally {
      log.mockRestore();
    }
  });
});

/**
 * The Legislative Counsel's Digest fallback (#1261).
 *
 * Tested through `execute`, not by calling the extractor directly. The
 * extractor having correct output proves nothing about whether the pipeline
 * ever calls it — that is precisely how the AG summary stage above came to be
 * skipped for a month while every unit test passed.
 */
describe("legislative digest fallback (#1261)", () => {
  const summaryOf = (result: { items: unknown[] }) =>
    (result.items[0] as Record<string, unknown>).summary as string | undefined;

  const html = `<table class="views-table"><tbody>
    <tr><td class="id">ACA 7</td></tr>
  </tbody></table>`;

  /** Long enough to clear the 200-character floor, as the real ones are. */
  const DIGEST_PDF =
    "Assembly Constitutional Amendment No. 7 LEGISLATIVE COUNSEL'S DIGEST " +
    "ACA 7, Jackson. Government preferences. The California Constitution, " +
    "pursuant to provisions enacted by Proposition 209, prohibits the state " +
    "from granting preferential treatment to any individual or group on the " +
    "basis of race, sex, color, ethnicity, or national origin in public " +
    "employment, public education, or public contracting, as specified. " +
    "This measure would instead limit that prohibition, as specified. " +
    "Resolved by the Assembly, the Senate concurring, that the Legislature";

  const build = (
    item: Record<string, unknown>,
    dataType = "propositions",
    legislativeDigest: unknown = CALIFORNIA_DIGEST_CONFIG,
  ) => {
    const source = {
      url: "https://www.sos.ca.gov/elections/ballot-measures/qualified-ballot-measures",
      dataType,
      legislativeDigest,
      staticManifest: {
        containerSelector: "table.views-table tbody",
        itemSelector: "tr",
        fieldMappings: [
          {
            fieldName: "externalId",
            selector: "td.id",
            extractionMethod: "text",
            required: true,
          },
        ],
      },
    } as never;
    const pipeline = new ScrapingPipelineService(
      { generate: jest.fn() } as never,
      {
        fetchWithRetry: jest.fn().mockResolvedValue({ content: html }),
      } as never,
      { analyze: jest.fn() } as never,
      { findActive: jest.fn(), save: jest.fn() } as never,
      {
        extract: jest
          .fn()
          .mockReturnValue({ items: [item], warnings: [], errors: [] }),
      } as never,
      { map: jest.fn().mockImplementation((r: unknown) => r) } as never,
      { evaluate: jest.fn().mockReturnValue({ shouldHeal: false }) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        enrichItems: jest.fn().mockImplementation((r: unknown) => r),
        enrichSummaries: jest.fn().mockImplementation((r: unknown) => r),
      } as never,
      { discover: jest.fn() } as never,
      null as never,
    );
    return { pipeline, source };
  };

  it("derives nothing from a source that declares no digest (#1560)", async () => {
    // Another region's documents are not read by this one's wording.
    const { pipeline, source } = build(
      { externalId: "ACA 7", fullText: DIGEST_PDF },
      "propositions",
      null,
    );

    const result = await pipeline.execute(source, "california");

    expect(summaryOf(result)).toBeUndefined();
    expect(result.warnings.join(" ")).toMatch(
      /declares no legislativeDigest markers/,
    );
  });

  it("fills a blank summary from the digest already on fullText", async () => {
    const { pipeline, source } = build({
      externalId: "ACA 7",
      fullText: DIGEST_PDF,
    });

    const result = await pipeline.execute(source, "california");

    expect(summaryOf(result)).toContain("The California Constitution");
    expect(summaryOf(result)).not.toContain("Resolved by the Assembly");
  });

  /**
   * The AG title-and-summary is written for the ballot; the digest is written
   * for legislators. Where both exist the AG text is the better summary, and
   * this stage runs last precisely so it cannot clobber it.
   */
  it("never overwrites a summary that enrichment already produced", async () => {
    const { pipeline, source } = build({
      externalId: "ACA 7",
      fullText: DIGEST_PDF,
      summary: "The Attorney General's own title and summary text.",
    });

    const result = await pipeline.execute(source, "california");

    expect(summaryOf(result)).toBe(
      "The Attorney General's own title and summary text.",
    );
  });

  it("leaves non-proposition sources alone", async () => {
    const { pipeline, source } = build(
      { externalId: "ACA 7", fullText: DIGEST_PDF },
      "bills",
    );

    const result = await pipeline.execute(source, "california");

    expect(summaryOf(result)).toBeUndefined();
  });

  /**
   * A vote threshold the OCR destroyed must be reported, never guessed.
   */
  it("warns when the OCR dropped a fraction glyph", async () => {
    const { pipeline, source } = build({
      externalId: "ACA 22",
      fullText:
        "LEGISLATIVE COUNSEL’S DIGEST ACA 22, as introduced, Wicks. Local " +
        "taxes: limitation. The California Constitution conditions the " +
        "imposition of a special tax by a local government upon the approval " +
        "of % of the voters of the local government voting on that tax, and " +
        "this measure would revise that threshold, as specified by statute.",
    });

    const result = await pipeline.execute(source, "california");

    expect(result.warnings.join(" ")).toMatch(
      /percent sign with no number|dropped a fraction glyph/,
    );
  });
});

// ─── maxItems: bounding the detail crawl (#1387) ──────────────────────────────

/**
 * `maxReps: 5` used to cap bio GENERATION only, so a 5-rep smoke test still
 * performed 120 detail fetches plus 80 secondary `/biography` fetches with
 * retries against two government sites. The cap now reaches the fetch phase.
 *
 * It bounds detail fetches, NOT the roster: rows beyond the cap keep
 * everything the single list request already gave them and simply lose their
 * `detailUrl`, so the crawler — which filters on it — never visits them.
 * Dropping the rows would make a smoke test silently shrink the corpus.
 */
describe("ScrapingPipelineService detail-crawl cap (#1387)", () => {
  const ROSTER = "https://www.assembly.ca.gov/assemblymembers";

  const source = {
    url: ROSTER,
    dataType: "representatives",
    staticManifest: {
      containerSelector: "ul",
      itemSelector: "li",
      fieldMappings: [
        {
          fieldName: "externalId",
          selector: "a",
          extractionMethod: "text",
          required: true,
        },
      ],
    },
  } as never;

  /** Five roster rows, each carrying a detail link — the shape being capped. */
  const items = () =>
    Array.from({ length: 5 }, (_, i) => ({
      externalId: `ca-assembly-${i + 1}`,
      name: `Member ${i + 1}`,
      detailUrl: `/assemblymembers/${i + 1}`,
    }));

  const build = (enrichItems: jest.Mock) => {
    const extractor = {
      extract: jest
        .fn()
        .mockReturnValue({ items: items(), warnings: [], errors: [] }),
    };
    return new ScrapingPipelineService(
      { generate: jest.fn() } as never,
      {
        fetchWithRetry: jest
          .fn()
          .mockResolvedValue({ content: "<html><ul></ul></html>" }),
      } as never,
      { analyze: jest.fn() } as never,
      { findActive: jest.fn(), save: jest.fn() } as never,
      extractor as never,
      { map: jest.fn().mockImplementation((r: unknown) => r) } as never,
      { evaluate: jest.fn().mockReturnValue({ shouldHeal: false }) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        enrichItems,
        enrichSummaries: jest.fn().mockImplementation((r: unknown) => r),
      } as never,
      { discover: jest.fn() } as never,
      null as never,
    );
  };

  /** What the crawler would actually go and fetch. */
  const fetchable = (enrichItems: jest.Mock): number =>
    (
      enrichItems.mock.calls[0][0] as { items: { detailUrl?: unknown }[] }
    ).items.filter((i) => i.detailUrl).length;

  it("caps the items the crawler will fetch", async () => {
    const enrichItems = jest.fn().mockImplementation((r: unknown) => r);
    const pipeline = build(enrichItems);

    await pipeline.execute(source, "california", undefined, undefined, {
      maxItems: 2,
    });

    expect(fetchable(enrichItems)).toBe(2);
  });

  // This adds a bound; it must not introduce a default.
  it("sweeps everything when no cap is given", async () => {
    const enrichItems = jest.fn().mockImplementation((r: unknown) => r);
    const pipeline = build(enrichItems);

    await pipeline.execute(source, "california");

    expect(fetchable(enrichItems)).toBe(5);
  });

  // The roster is the cheap part — one list request already paid for it.
  // A capped run must not silently shrink the corpus.
  it("keeps every roster row, only removing their detail links", async () => {
    const enrichItems = jest.fn().mockImplementation((r: unknown) => r);
    const pipeline = build(enrichItems);

    await pipeline.execute(source, "california", undefined, undefined, {
      maxItems: 2,
    });

    const passed = enrichItems.mock.calls[0][0] as {
      items: { externalId: string; name: string }[];
    };
    expect(passed.items).toHaveLength(5);
    expect(passed.items.map((i) => i.name)).toEqual([
      "Member 1",
      "Member 2",
      "Member 3",
      "Member 4",
      "Member 5",
    ]);
  });

  it("treats a cap larger than the roster as no cap", async () => {
    const enrichItems = jest.fn().mockImplementation((r: unknown) => r);
    const pipeline = build(enrichItems);

    await pipeline.execute(source, "california", undefined, undefined, {
      maxItems: 50,
    });

    expect(fetchable(enrichItems)).toBe(5);
  });
});

// ─── the website as a detail page (#1643) ─────────────────────────────────────

/**
 * An item with no detailUrl used to fall back to its website for every
 * source. Without declared `detailFields` the crawler's only plan for that
 * page is an AI guess, so the fallback now needs them.
 */
describe("ScrapingPipelineService website fallback (#1643)", () => {
  const ROSTER = "https://county.example.gov/board";
  const SITE = (n: number) => `https://county.example.gov/directory?eid=${n}`;

  const manifest = {
    containerSelector: "ul",
    itemSelector: "li",
    fieldMappings: [
      {
        fieldName: "name",
        selector: "h3",
        extractionMethod: "text",
        required: true,
      },
    ],
  };

  const sourceWith = (extra: Record<string, unknown> = {}) =>
    ({
      url: ROSTER,
      dataType: "representatives",
      staticManifest: manifest,
      ...extra,
    }) as never;

  const build = (
    items: Record<string, unknown>[],
    enrichItems = jest.fn().mockImplementation((r: unknown) => r),
  ) => {
    const pipeline = new ScrapingPipelineService(
      { generate: jest.fn() } as never,
      {
        fetchWithRetry: jest
          .fn()
          .mockResolvedValue({ content: "<html><ul></ul></html>" }),
      } as never,
      { analyze: jest.fn() } as never,
      { findActive: jest.fn(), save: jest.fn() } as never,
      {
        extract: jest.fn().mockReturnValue({ items, warnings: [], errors: [] }),
      } as never,
      { map: jest.fn().mockImplementation((r: unknown) => r) } as never,
      { evaluate: jest.fn().mockReturnValue({ shouldHeal: false }) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        enrichItems,
        enrichSummaries: jest.fn().mockImplementation((r: unknown) => r),
      } as never,
      { discover: jest.fn() } as never,
      null as never,
    );
    return { pipeline, enrichItems };
  };

  /** Nested, as a static manifest's dot-notated mapping leaves it. */
  const nested = () =>
    [1, 2].map((n) => ({
      name: `Member ${n}`,
      contactInfo: { website: SITE(n) },
    }));

  const crawled = (enrichItems: jest.Mock): unknown[] =>
    enrichItems.mock.calls.length === 0
      ? []
      : (
          enrichItems.mock.calls[0][0] as { items: { detailUrl?: unknown }[] }
        ).items
          .map((i) => i.detailUrl)
          .filter(Boolean);

  let log: jest.SpyInstance;
  beforeEach(() => {
    log = jest.spyOn(Logger.prototype, "log").mockImplementation(() => {});
  });
  afterEach(() => log.mockRestore());

  const skipLines = () =>
    log.mock.calls
      .map((c) => String(c[0]))
      .filter((m) => m.includes("declares no detailFields"));

  it("does not crawl a website when the source declares no detailFields", async () => {
    const { pipeline, enrichItems } = build(nested());

    const result = await pipeline.execute(sourceWith(), "california");

    expect(enrichItems).not.toHaveBeenCalled();
    // The roster rows themselves are unaffected.
    expect(result.items).toHaveLength(2);
  });

  it("says once how many it skipped, and why", async () => {
    const { pipeline } = build(nested());

    await pipeline.execute(sourceWith(), "california");

    expect(skipLines()).toEqual([
      `2 item(s) from ${ROSTER} have a website but no detail link; ` +
        "not crawled, because the source declares no detailFields",
    ]);
  });

  it("crawls the website when the source declares detailFields", async () => {
    const { pipeline, enrichItems } = build(nested());

    await pipeline.execute(
      sourceWith({ detailFields: { bio: ".bio" } }),
      "california",
    );

    expect(crawled(enrichItems)).toEqual([SITE(1), SITE(2)]);
    expect(skipLines()).toEqual([]);
  });

  it("reads a flat dot-notated website key too", async () => {
    const { pipeline, enrichItems } = build([
      { name: "Member 1", "contactInfo.website": SITE(1) },
    ]);

    await pipeline.execute(
      sourceWith({ detailFields: { bio: ".bio" } }),
      "california",
    );

    expect(crawled(enrichItems)).toEqual([SITE(1)]);
  });

  // `{}` is a declaration too. The crawler itself then fetches nothing
  // (`readsNothing`); the pipeline does not second-guess that here.
  it("treats empty detailFields as declared", async () => {
    const { pipeline, enrichItems } = build(nested());

    await pipeline.execute(sourceWith({ detailFields: {} }), "california");

    expect(crawled(enrichItems)).toEqual([SITE(1), SITE(2)]);
    expect(skipLines()).toEqual([]);
  });

  // A detail link the source maps is a choice made in its config, not a guess.
  it("still crawls a mapped detailUrl without detailFields", async () => {
    const { pipeline, enrichItems } = build([
      {
        name: "Member 1",
        detailUrl: "https://county.example.gov/board/1",
        contactInfo: { website: SITE(1) },
      },
    ]);

    await pipeline.execute(sourceWith(), "california");

    expect(crawled(enrichItems)).toEqual([
      "https://county.example.gov/board/1",
    ]);
    expect(skipLines()).toEqual([]);
  });

  // The primary page would still be read by a guessed plan, so a secondary
  // page alone is not a declaration.
  it("does not count secondaryDetail alone as declared", async () => {
    const { pipeline, enrichItems } = build(nested());

    await pipeline.execute(
      sourceWith({
        secondaryDetail: {
          urlFrom: "contactInfo.website",
          urlSuffix: "/biography",
          fields: { bio: ".bio" },
        },
      }),
      "california",
    );

    expect(enrichItems).not.toHaveBeenCalled();
    expect(skipLines()).toHaveLength(1);
  });

  // Skipped items never had a detail link, so they take no place under the
  // cap (#1387): the cap counts only what would be fetched.
  it("does not let skipped items use up the detail-crawl cap", async () => {
    const { pipeline, enrichItems } = build([
      { name: "Mapped 1", detailUrl: "https://county.example.gov/board/1" },
      { name: "Site only", contactInfo: { website: SITE(9) } },
      { name: "Mapped 2", detailUrl: "https://county.example.gov/board/2" },
    ]);

    await pipeline.execute(sourceWith(), "california", undefined, undefined, {
      maxItems: 2,
    });

    expect(crawled(enrichItems)).toEqual([
      "https://county.example.gov/board/1",
      "https://county.example.gov/board/2",
    ]);
  });

  it("ignores a website that is blank or not a string", async () => {
    const { pipeline, enrichItems } = build([
      { name: "Blank", contactInfo: { website: "  " } },
      { name: "Object", contactInfo: { website: { href: SITE(1) } } },
    ]);

    await pipeline.execute(
      sourceWith({ detailFields: { bio: ".bio" } }),
      "california",
    );

    expect(enrichItems).not.toHaveBeenCalled();
  });

  it("says nothing when no item has a website", async () => {
    const { pipeline, enrichItems } = build([{ name: "Member 1" }]);

    await pipeline.execute(sourceWith(), "california");

    expect(enrichItems).not.toHaveBeenCalled();
    expect(skipLines()).toEqual([]);
  });
});
