import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RegionModule } from '@opuspopuli/region-provider';
import {
  QueueModule,
  QueueService,
  STRUCTURAL_ANALYSIS_QUEUE,
  resolveQueuePrefix,
} from '@opuspopuli/queue-provider';
import type {
  StructuralAnalysisJobData,
  AnalysisRequestSource,
} from '@opuspopuli/queue-provider';
import {
  ScrapingPipelineModule,
  ScrapingPipelineService,
  MANIFEST_MISSING_CALLBACK,
  EXECUTION_TRACKER_REPOSITORY,
  BULK_ARCHIVE,
  BULK_IMPORT_LEDGER,
  type ManifestMissingArgs,
  ConfigValidator,
} from '@opuspopuli/scraping-pipeline';
import {
  ExtractionModule,
  CacheFactory,
  FallbackCache,
  HOST_RATE_LIMITER_KEY,
  OCR_SERVICE,
  PDF_PARSE_LANE,
  SOURCE_ARCHIVE,
} from '@opuspopuli/extraction-provider';
import { MemoryCache } from '@opuspopuli/common';
import { LLMModule } from '@opuspopuli/llm-provider';
import { OcrModule, OcrService } from '@opuspopuli/ocr-provider';
import { PromptClientModule } from '@opuspopuli/prompt-client';
import { RegionDomainService } from './region.service';
import {
  REGION_CACHE_VERSION,
  RegionCacheService,
  regionCacheTtlMs,
} from './region-cache.service';
import { RegionSyncService } from './region-sync.service';
import { BillSummaryService } from './bill-summary.service';
import { BillSummaryResolver } from './bill-summary.resolver';
import { PublicJurisdictionService } from './public-jurisdiction.service';
import { PublicJurisdictionResolver } from './public-jurisdiction.resolver';
import { GeocodingService } from 'src/common/geocoding/geocoding.service';
import { PropositionsSyncService } from './propositions-sync.service';
import { MeetingsSyncService } from './meetings-sync.service';
import { RepresentativesSyncService } from './representatives-sync.service';
import { CampaignFinanceSyncService } from './campaign-finance-sync.service';
import { BillsPubinfoSyncService } from './bills-pubinfo-sync.service';
import { CivicsSyncService } from './civics-sync.service';
import { ChildJobQueues } from 'src/common/child-jobs/child-job-queues';
import { CountyThresholdSyncService } from './county-threshold-sync.service';
import { ElectionCalendarSyncService } from './election-calendar-sync.service';
import { CountyThresholdQueryService } from './county-threshold-query.service';
import { CountyGovernmentsQueryService } from './county-governments-query.service';
import { CountyStatisticsQueryService } from './county-statistics-query.service';
import { DataSourcesQueryService } from './data-sources-query.service';
import { StateLegislatureQueryService } from './state-legislature-query.service';
import { CountyStatisticsSyncService } from './county-statistics-sync.service';
import { RegionPluginService } from './region-plugin.service';
import { ClaimBackfillService } from './claim-backfill.service';
import { ClaimEvidenceMetricsService } from './claim-evidence-metrics.service';
import { QualityAggregatesService } from './quality/quality-aggregates.service';
import { QualityRecorderService } from './quality/quality-recorder.service';
import { QualityScorecardService } from './quality/quality-scorecard.service';
import { RegionQualityResolver } from './region-quality.resolver';
import { ClaimSourceResolverService } from './claim-source-resolver.service';
import { RegionQueryService } from './region-query.service';
import { RegionSearchService } from './region-search.service';
import { RegionResolver } from './region.resolver';
import {
  CommitteeRelevanceCacheLookup,
  LegislativeCommitteeRelevanceFieldResolver,
  LegislativeCommitteeDetailRelevanceFieldResolver,
} from './legislative-committee-relevance.field.resolver';
import { BioGeneratorService } from './bio-generator.service';
import { CommitteeSummaryGeneratorService } from './committee-summary-generator.service';
import { EntityActivitySummaryGeneratorService } from './entity-activity-summary-generator.service';
import { PropositionAnalysisService } from './proposition-analysis.service';
import { PropositionEmbeddingService } from './proposition-embedding.service';
import { SourceVersionService } from './source-version.service';
import { SnapshotRetentionService } from './snapshot-retention.service';
import { SourceStoreMetricsService } from './source-store-metrics.service';
import { EmbeddingsModule } from '@opuspopuli/embeddings-provider';
import { MinutesSummaryService } from './minutes-summary.service';
import { PropositionFinanceLinkerService } from './proposition-finance-linker.service';
import { CandidateCommitteeLinkerService } from './candidate-committee-linker.service';
import { IndependentExpenditureLinkerService } from './independent-expenditure-linker.service';
import { CoverPageLinkerService } from './cover-page-linker.service';
import { AmendmentSupersessionService } from './amendment-supersession.service';
import { FilingReconciliationService } from './filing-reconciliation.service';
import { FundingBasisService } from './funding-basis.service';
import { PropositionFundingService } from './proposition-funding.service';
import { RepresentativeFundingService } from './representative-funding.service';
import { LegislativeCommitteeLinkerService } from './legislative-committee-linker.service';
import { LegislativeActionLinkerService } from './legislative-action-linker.service';
import { BoundaryLoaderService } from './boundary-loader.service';
import { ShapesBuilderService } from './shapes/shapes-builder.service';
import { ShapesQueryService } from './shapes/shapes-query.service';
import { ShapesPublisherService } from './shapes/shapes-publisher.service';
import { TigerFetcher } from './boundary-fetchers/tiger.fetcher';
import { GeoportalFetcher } from './boundary-fetchers/geoportal.fetcher';
import { LegislativeCommitteeService } from './legislative-committee.service';
import { LegislativeCommitteeDescriptionGeneratorService } from './legislative-committee-description-generator.service';
import { PrismaManifestRepository } from '../infrastructure/prisma-manifest-repository';
import { PrismaSourceArchive } from '../infrastructure/prisma-source-archive';
import { QueuedPdfParseLane } from '../infrastructure/queued-pdf-parse-lane';
import { PrismaBulkArchive } from '../infrastructure/prisma-bulk-archive';
import { PrismaBulkImportLedger } from '../infrastructure/prisma-bulk-import-ledger';
import { StorageModule } from '@opuspopuli/storage-provider';
import { PrismaIngestionWatermarkRepository } from '../infrastructure/prisma-ingestion-watermark-repository';
import { PrismaExecutionTrackerRepository } from '../infrastructure/prisma-execution-tracker-repository';
import {
  DEFAULT_HOST_RATE,
  HOST_RATE_LIMITER,
  REGION_CACHE,
} from './region.tokens';
import { PipelineJobService } from './pipeline-job.service';
import { StructuralAnalysisJobService } from './structural-analysis-job.service';
import { randomUUID } from 'crypto';
import { requirePromptServiceUrl } from 'src/common/config/shared-app.config';

// RelationalDbModule is global, no need to import

const queueModuleAsyncConfig = {
  inject: [ConfigService],
  useFactory: (config: ConfigService) => ({
    url: config.get('REDIS_URL') || 'redis://localhost:6379',
    prefix: resolveQueuePrefix(config.get('BULLMQ_PREFIX')),
  }),
};

const promptClientAsyncConfig = {
  inject: [ConfigService],
  useFactory: (config: ConfigService) => ({
    config: {
      promptServiceUrl: requirePromptServiceUrl(config, 'region'),
      promptServiceApiKey: config.get('PROMPT_SERVICE_API_KEY'),
      hmacNodeId: config.get('PROMPT_SERVICE_NODE_ID'),
    },
  }),
};

/**
 * Region Domain Module
 *
 * Provides civic data management for the region.
 * Uses the plugin architecture to dynamically load region providers from DB config.
 * Wires the scraping pipeline for declarative plugin support.
 *
 * LLMModule and PromptClientModule are imported at both the top level (for
 * BioGeneratorService) and inside ScrapingPipelineModule.forRoot() (for the
 * pipeline's internal services). NestJS modules can't access sibling
 * providers across scopes, so each scope needs its own import.
 */
@Module({
  imports: [
    // #1645: the loader runs the full config check on every plugin it builds.
    RegionModule.forPlugins({ validateConfig: ConfigValidator.validate }),
    LLMModule,
    // #1074: embeds the filed-measure corpus so a scanned petition can be
    // matched by retrieval instead of substring search.
    EmbeddingsModule,
    QueueModule.forRootAsync(queueModuleAsyncConfig),
    PromptClientModule.forRootAsync(promptClientAsyncConfig),
    ScrapingPipelineModule.forRoot({
      imports: [
        LLMModule,
        // ExtractionModule.forRoot is configured below to import OcrModule
        // and bind the OCR_SERVICE token inside ExtractionModule's own DI
        // scope — that's what ExtractionProvider injects, and providers
        // declared at ScrapingPipelineModule's scope are NOT visible to it.
        ExtractionModule.forRoot({
          // QueueModule for the S6 CPU lane below — ExtractionModule's scope
          // sees no sibling's providers, the same reason QueueModule is
          // imported again for the pipeline.
          extraImports: [
            OcrModule,
            QueueModule.forRootAsync(queueModuleAsyncConfig),
          ],
          extraProviders: [
            {
              provide: OCR_SERVICE,
              useExisting: OcrService,
            },
            // SOURCE_ARCHIVE must be declared here, not at an outer scope,
            // for the same reason OCR_SERVICE is: ExtractionProvider injects
            // it from inside ExtractionModule's own DI scope (#1276).
            SourceVersionService,
            PrismaSourceArchive,
            {
              provide: SOURCE_ARCHIVE,
              useExisting: PrismaSourceArchive,
            },
            // S6: archived PDFs parse on the `pdf-parse` queue, on whichever
            // host consumes it (docs/plans/propositions-phase-b.md).
            ChildJobQueues,
            QueuedPdfParseLane,
            { provide: PDF_PARSE_LANE, useExisting: QueuedPdfParseLane },
          ],
        }),
        PromptClientModule.forRootAsync(promptClientAsyncConfig),
        // QueueModule must be imported here (not just at RegionDomainModule scope)
        // because ScrapingPipelineModule's DI scope cannot see sibling providers.
        QueueModule.forRootAsync(queueModuleAsyncConfig),
        // Storage for the bulk-archive tier (#1277). Nothing in the region app
        // imported this before — only users and documents did — so
        // STORAGE_PROVIDER was unresolvable here and PrismaBulkArchive would
        // have recorded every snapshot without its bytes, warning each time
        // and otherwise looking like it worked.
        StorageModule,
      ],
      providers: [
        PrismaManifestRepository,
        {
          provide: 'MANIFEST_REPOSITORY',
          useExisting: PrismaManifestRepository,
        },
        PrismaIngestionWatermarkRepository,
        {
          provide: 'INGESTION_WATERMARK_REPOSITORY',
          useExisting: PrismaIngestionWatermarkRepository,
        },
        PrismaExecutionTrackerRepository,
        {
          provide: EXECUTION_TRACKER_REPOSITORY,
          useExisting: PrismaExecutionTrackerRepository,
        },
        // Retains bulk exports (#1277). Declared inside the pipeline's own
        // scope, like the repositories above, because BulkDownloadHandler
        // resolves the token from there and providers declared at an outer
        // scope are invisible to it.
        PrismaBulkArchive,
        {
          provide: BULK_ARCHIVE,
          useExisting: PrismaBulkArchive,
        },
        // Which bulk imports completed, so unchanged rows can be skipped
        // (campaign-finance-phase-b.md, D3). Same scope rule as BULK_ARCHIVE.
        PrismaBulkImportLedger,
        {
          provide: BULK_IMPORT_LEDGER,
          useExisting: PrismaBulkImportLedger,
        },
        StructuralAnalysisJobService,
        {
          provide: MANIFEST_MISSING_CALLBACK,
          useFactory:
            (
              queueService: QueueService,
              jobService: StructuralAnalysisJobService,
            ) =>
            async (args: ManifestMissingArgs) => {
              // Skip if an analysis job is already queued or running for this source.
              const active = await jobService.findActiveForSource(
                args.regionId,
                args.sourceUrl,
                args.dataType,
              );
              if (active) return;

              const jobId = randomUUID();
              // Enqueue first so the worker can start immediately; create the DB
              // record after. markRunning upserts, so a worker that races ahead
              // before create() completes is handled gracefully.
              const bullmqJobId =
                await queueService.enqueue<StructuralAnalysisJobData>(
                  STRUCTURAL_ANALYSIS_QUEUE,
                  {
                    structuralAnalysisJobId: jobId,
                    regionId: args.regionId,
                    sourceUrl: args.sourceUrl,
                    ...(args.fetchUrl && { fetchUrl: args.fetchUrl }),
                    dataType: args.dataType,
                    contentGoal: args.contentGoal,
                    category: args.category,
                    hints: args.hints,
                    requestedBy: args.requestedBy as AnalysisRequestSource,
                  },
                );
              await jobService.create({
                id: jobId,
                bullmqJobId,
                regionId: args.regionId,
                sourceUrl: args.sourceUrl,
                dataType: args.dataType,
                requestedBy: args.requestedBy as AnalysisRequestSource,
              });
            },
          inject: [QueueService, StructuralAnalysisJobService],
        },
      ],
    }),
  ],
  providers: [
    RegionCacheService,
    {
      // Built like ExtractionProvider's own (same Redis, same key, same
      // default), so the two share buckets and policies by key (S1).
      provide: HOST_RATE_LIMITER,
      useFactory: () =>
        CacheFactory.createHostRateLimiter(
          CacheFactory.createConfigFromEnv({
            rateLimitOptions: DEFAULT_HOST_RATE,
            rateLimiterKey: HOST_RATE_LIMITER_KEY,
          }),
        ),
    },
    RegionPluginService,
    RegionSyncService,
    PropositionsSyncService,
    MeetingsSyncService,
    RepresentativesSyncService,
    CampaignFinanceSyncService,
    BillsPubinfoSyncService,
    CivicsSyncService,
    ChildJobQueues,
    CountyThresholdSyncService,
    ElectionCalendarSyncService,
    CountyThresholdQueryService,
    CountyGovernmentsQueryService,
    CountyStatisticsQueryService,
    DataSourcesQueryService,
    StateLegislatureQueryService,
    CountyStatisticsSyncService,
    RegionQueryService,
    ClaimBackfillService,
    ClaimEvidenceMetricsService,
    QualityAggregatesService,
    QualityRecorderService,
    QualityScorecardService,
    ClaimSourceResolverService,
    RegionSearchService,
    RegionDomainService,
    RegionResolver,
    BillSummaryService,
    BillSummaryResolver,
    RegionQualityResolver,
    // Anonymous district lookup (#1456).
    GeocodingService,
    PublicJurisdictionService,
    PublicJurisdictionResolver,
    ShapesQueryService,
    CommitteeRelevanceCacheLookup,
    LegislativeCommitteeRelevanceFieldResolver,
    LegislativeCommitteeDetailRelevanceFieldResolver,
    PipelineJobService,
    StructuralAnalysisJobService,
    BioGeneratorService,
    CommitteeSummaryGeneratorService,
    EntityActivitySummaryGeneratorService,
    PropositionAnalysisService,
    PropositionEmbeddingService,
    SnapshotRetentionService,
    // Also declared inside ExtractionModule's scope above, where the archive
    // port resolves it. Both are needed: providers in that inner scope are
    // invisible out here, and the sync services fill each archived artifact's
    // derived text at the upsert (#1306).
    //
    // Two instances, deliberately. The service holds no state, and
    // `RelationalDbModule` is `@Global()`, so both resolve the SAME DbService
    // and therefore the same Prisma connection pool — the cost is one object,
    // not a second client.
    SourceVersionService,
    SourceStoreMetricsService,
    MinutesSummaryService,
    PropositionFinanceLinkerService,
    CandidateCommitteeLinkerService,
    IndependentExpenditureLinkerService,
    CoverPageLinkerService,
    AmendmentSupersessionService,
    FilingReconciliationService,
    FundingBasisService,
    PropositionFundingService,
    RepresentativeFundingService,
    LegislativeCommitteeLinkerService,
    LegislativeCommitteeService,
    LegislativeCommitteeDescriptionGeneratorService,
    LegislativeActionLinkerService,
    BoundaryLoaderService,
    ShapesBuilderService,
    ShapesPublisherService,
    TigerFetcher,
    GeoportalFetcher,
    // Alias for injecting the pipeline into RegionDomainService
    {
      provide: 'SCRAPING_PIPELINE',
      useExisting: ScrapingPipelineService,
    },
    // Redis-backed cache with in-memory fallback for region reference data (#459)
    // Off under NODE_ENV=test unless REGION_CACHE_TTL_MS says otherwise (#1525)
    {
      provide: REGION_CACHE,
      useFactory: () => {
        const logger = new Logger('RegionCache');
        const ttlMs = regionCacheTtlMs(process.env, (message) =>
          logger.warn(message),
        );

        const config = CacheFactory.createConfigFromEnv();
        const primary = CacheFactory.createCache<string>({
          ...config,
          // Versioned, so builds that write different formats never read
          // each other's entries (#1525).
          keyPrefix: `region:${REGION_CACHE_VERSION}:`,
          cacheOptions: { ttlMs },
        });
        const fallback = new MemoryCache<string>({
          ttlMs,
          maxSize: 200,
        });
        return new FallbackCache<string>(primary, fallback);
      },
    },
  ],
  exports: [
    RegionDomainService,
    RegionSyncService,
    RegionQueryService,
    ClaimBackfillService,
    ClaimEvidenceMetricsService,
    // The region-worker checks each sync against the quality bar (#1617).
    QualityRecorderService,
    ClaimSourceResolverService,
    PipelineJobService,
    StructuralAnalysisJobService,
    MinutesSummaryService,
    CivicsSyncService,
    PropositionAnalysisService,
    // The bill-summary queue's consumer (region-worker), D7.
    BillSummaryService,
    // The representatives S4 queues' consumers (region-worker).
    BioGeneratorService,
    CommitteeSummaryGeneratorService,
    LegislativeCommitteeDescriptionGeneratorService,
    EntityActivitySummaryGeneratorService,
    // The S6 CPU lane's consumer (region-worker) loads and records parses.
    SourceVersionService,
    BoundaryLoaderService,
    QueueModule,
    ScrapingPipelineModule,
  ],
})
export class RegionDomainModule {}
