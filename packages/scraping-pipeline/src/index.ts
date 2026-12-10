/**
 * Scraping Pipeline
 *
 * AI-powered schema-on-read scraping pipeline for Opus Populi.
 *
 * Instead of hardcoded CSS selectors, this pipeline uses AI to analyze
 * website structure and derive extraction rules as versioned manifests.
 * Content extraction is then deterministic and cheap (Cheerio-based),
 * while structural analysis is expensive but cached.
 */

// Core pipeline
export { ScrapingPipelineService } from "./pipeline/pipeline.service.js";
export {
  ExecutionTrackerService,
  EXECUTION_TRACKER_REPOSITORY,
  type ExecutionTrackerRepository,
  type ExecutionRecord,
  type ExecutionStats,
  type ExecutionStatus,
} from "./pipeline/execution-tracker.service.js";
export {
  ScrapingPipelineModule,
  MANIFEST_MISSING_CALLBACK,
  type ManifestMissingArgs,
  type ScrapingPipelineModuleOptions,
} from "./scraping-pipeline.module.js";

// Analysis
export {
  StructuralAnalyzerService,
  manifestConfigHash,
} from "./analysis/structural-analyzer.service.js";
export {
  extractHtmlSkeleton,
  computeStructureHash,
} from "./analysis/structure-hasher.js";
export { PromptClientService } from "./analysis/prompt-client.service.js";

// Manifest management
export { ManifestStoreService } from "./manifest/manifest-store.service.js";
export { ManifestComparator } from "./manifest/manifest-comparator.js";

// Extraction
export { ManifestExtractorService } from "./extraction/manifest-extractor.service.js";
export { FieldTransformer } from "./extraction/field-transformer.js";
export { ExtractionValidator } from "./extraction/extraction-validator.js";
export {
  resolveCompositeTemplate,
  type CompositeFormatter,
  type CompositeResult,
} from "./extraction/composite-template.js";

// Domain mapping
export { DomainMapperService } from "./mapping/domain-mapper.service.js";
// Exported for the proposition summary backfill (#1261): the sync path can
// only repair a measure still listed at its source, so the backfill re-runs
// these two over `fullText` already in the database.
export {
  detectSummaryEcho,
  type SummaryEchoVerdict,
} from "./mapping/summary-echo.js";
export {
  extractLegislativeDigest,
  type LegislativeDigestResult,
} from "./crawling/legislative-digest.js";
export {
  compileMarker,
  legislativeDigestMarkersOf,
  titleAndSummaryMarkersOf,
  type LegislativeDigestMarkers,
  type TitleAndSummaryMarkers,
} from "./crawling/document-markers.js";

// Self-healing
export { SelfHealingService } from "./healing/self-healing.service.js";

// Source type handlers
export { BulkDownloadHandler } from "./handlers/bulk-download.handler.js";
export {
  parseXlsxGrid,
  columnIndexFromRef,
  type SheetGrid,
} from "./handlers/xlsx-sheet.parser.js";
export { parsePdfGrid } from "./handlers/pdf-table.parser.js";
export { ApiIngestHandler } from "./handlers/api-ingest.handler.js";
export { PdfExtractHandler } from "./handlers/pdf-extract.handler.js";
export { TextExtractorService } from "./extraction/text-extractor.service.js";
export { DetailCrawlerService } from "./crawling/detail-crawler.service.js";
export {
  LinkDiscoveryService,
  type LinkDiscoveryResult,
} from "./crawling/link-discovery.service.js";

// Validation
export { ConfigValidator } from "./validation/config-validator.js";

// Re-export pipeline types from common
export type {
  StructuralManifest,
  ExtractionRuleSet,
  FieldMapping,
  FieldTransform,
  FieldTransformType,
  ExtractionMethod,
  PaginationRule,
  PreprocessingStep,
  DataSourceConfig,
  DeclarativeRegionConfig,
  StructuralAnalysisResult,
  ExtractionResult,
  RawExtractionResult,
  PipelineMetrics,
  PromptServiceResponse,
} from "@opuspopuli/common";
export {
  BULK_ARCHIVE,
  type IBulkArchive,
  type BulkSnapshotCandidate,
} from "./handlers/bulk-archive.port.js";
export {
  BULK_IMPORT_LEDGER,
  type IBulkImportLedger,
} from "./handlers/bulk-import-ledger.port.js";
export {
  BULK_MAPPING_VERSION,
  bulkImportKey,
} from "./handlers/bulk-import-key.js";
