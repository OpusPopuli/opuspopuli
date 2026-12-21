/**
 * Metrics Module
 *
 * Provides Prometheus metrics endpoints and automatic request tracking.
 *
 * ## What Prometheus Does:
 * 1. Your service exposes metrics at /metrics in the OpenMetrics text
 *    format (switched from Prometheus 0.0.4 text in M1 — exemplars require
 *    it; see `forRoot` below)
 * 2. Prometheus server scrapes this endpoint periodically (every 15-30s)
 * 3. Prometheus stores the time-series data
 * 4. Grafana visualizes the data with dashboards
 *
 * ## Endpoints:
 * - GET /metrics - metrics in OpenMetrics text format
 *
 * @see https://github.com/OpusPopuli/opuspopuli/issues/213
 */
import { DynamicModule, Module, Provider } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { METRICS_OBSERVER } from '@opuspopuli/common';
import {
  PrometheusModule,
  makeCounterProvider,
  makeHistogramProvider,
  makeGaugeProvider,
} from '@willsoto/nestjs-prometheus';
import { Registry, register } from 'prom-client';
import type { OpenMetricsContentType } from 'prom-client';

import { MetricsService } from './metrics.service';
import { PromMetricsObserver } from './prom-metrics-observer';
import { WorkerMetricsBinding } from './worker-metrics-binding';
import { DbLaneCollector } from './db-lane-collector';
import { MetricsInterceptor } from './metrics.interceptor';

/**
 * Metrics Module Configuration Options
 */
export interface MetricsModuleOptions {
  /**
   * Service name for metric labels
   */
  serviceName: string;

  /**
   * Path for metrics endpoint
   * @default '/metrics'
   */
  metricsPath?: string;

  /**
   * Enable default Node.js metrics (memory, CPU, event loop)
   * @default true
   */
  defaultMetrics?: boolean;
}

/**
 * Metrics Module
 *
 * @example
 * ```typescript
 * // In your app.module.ts
 * import { MetricsModule } from 'src/common/metrics';
 *
 * @Module({
 *   imports: [
 *     MetricsModule.forRoot({ serviceName: 'users-service' }),
 *   ],
 * })
 * export class AppModule {}
 * ```
 */
@Module({})
export class MetricsModule {
  static forRoot(options: MetricsModuleOptions): DynamicModule {
    const metricsPath = options.metricsPath || '/metrics';
    const defaultMetrics = options.defaultMetrics ?? true;

    /**
     * Serve the scrape as OpenMetrics, which exemplars REQUIRE (M1,
     * `docs/plans/ingestion-resource-lanes.md` §2).
     *
     * Not a preference. prom-client renders an exemplar only `if (exemplar &&
     * isOpenMetrics)`, and refuses to even construct a histogram with
     * `enableExemplars` on a Prometheus-format registry — `TypeError:
     * Exemplars are supported only on OpenMetrics registries`. So this call
     * has to come before the providers below are instantiated, and if it is
     * ever removed the services fail loudly at boot rather than serving
     * exemplar-free metrics that look fine.
     *
     * Verified before switching, because the blast radius is every metric this
     * platform has and an unparseable scrape is a monitoring OUTAGE (#1343),
     * not a missing panel. Precisely what was tested: the document this
     * module renders was served with this content type to a throwaway
     * prom/prometheus v2.51.0 carrying the five `metric_relabel_configs` from
     * `observability/prometheus.yml`. It scraped clean — no partial scrape,
     * drop rules still matched exactly their targets without over-matching,
     * and the exemplar was retrievable from `/api/v1/query_exemplars`.
     *
     * The specific worry was the `_total` suffix, which OpenMetrics reserves
     * for counters. SIX families here end in it while not being counters:
     * `claims_total`, `documents_total`, `documents_embedded_total`, plus
     * prom-client's own `nodejs_active_handles_total`,
     * `nodejs_active_requests_total` and `nodejs_active_resources_total`.
     * Prometheus parsed every one as a gauge — which it must, or prom-client's
     * OpenMetrics mode would be unusable for everybody.
     *
     * Counter SAMPLES keep the suffix and only the family metadata loses it
     * (`# TYPE http_requests counter`, sample `http_requests_total{…}`), so no
     * existing alert rule or dashboard expression is renamed — all of them
     * query sample names. The visible consequence is cosmetic: Grafana's
     * metric browser and `/api/v1/metadata` now show the un-suffixed family.
     */
    // The cast is prom-client's typing, not a shortcut: the exported default
    // `register` is declared `Registry<PrometheusContentType>`, so its own
    // `setContentType` accepts only the content type it already has. The
    // method exists precisely to change it, and the runtime accepts either of
    // the two valid values.
    (register as unknown as Registry<OpenMetricsContentType>).setContentType(
      Registry.OPENMETRICS_CONTENT_TYPE,
    );

    // `worker_host` on every series a worker publishes (S2's stable node
    // identity, `WORKER_HOST`), so a multi-host node's panels split by host
    // name rather than by scrape address. Unset — the API services — adds
    // nothing.
    const workerHost = process.env.WORKER_HOST?.trim();
    if (workerHost) register.setDefaultLabels({ worker_host: workerHost });

    const providers: Provider[] = [
      {
        provide: 'METRICS_OPTIONS',
        useValue: options,
      },
      /**
       * The prom-client side of the metrics seam (M2).
       *
       * Packages measure through `MetricsObserver` and never touch
       * prom-client; this binds the one implementation. Auto-exported by the
       * filter below, and `global: true` makes it resolvable from any module
       * — which is what lets `LLMModule`'s lane factories pick it up with
       * `{ optional: true }` without importing anything from here.
       */
      {
        provide: METRICS_OBSERVER,
        useClass: PromMetricsObserver,
      },
      MetricsService,
      WorkerMetricsBinding,
      DbLaneCollector,
      // Register the interceptor globally for automatic HTTP metrics
      {
        provide: APP_INTERCEPTOR,
        useClass: MetricsInterceptor,
      },
      // Register custom metrics with the Prometheus registry
      makeCounterProvider({
        name: 'http_requests_total',
        help: 'Total number of HTTP requests',
        labelNames: ['method', 'route', 'status_code', 'service'],
      }),
      /**
       * No `route` label here, deliberately — see #1344.
       *
       * A histogram emits one series per bucket plus `_sum`, `_count` and
       * `+Inf`: twelve series for every label combination, where the counter
       * above costs one. `route` is the highest-cardinality dimension of the
       * four and is queried by **zero** dashboards and **zero** alert rules,
       * while `http_requests_total` keeps it for the per-route breakdowns that
       * are actually used. So dropping it here costs no signal and removes the
       * multiplier.
       */
      makeHistogramProvider({
        name: 'http_request_duration_seconds',
        help: 'Duration of HTTP requests in seconds (no route label — see #1344)',
        labelNames: ['method', 'status_code', 'service'],
        // Tighter buckets for API work: 5ms to 2.5s with more granularity in 10-100ms range
        buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
      }),
      makeCounterProvider({
        name: 'graphql_operations_total',
        help: 'Total number of GraphQL operations',
        labelNames: ['operation_name', 'operation_type', 'service', 'status'],
      }),
      /**
       * No `operation_name` label here either, and this one matters more than
       * the HTTP case (#1344).
       *
       * GraphQL operation names are chosen by the **client**, so this label is
       * reachable from untrusted input: a caller sending arbitrary names adds
       * twelve series each. Prometheus runs under a 512M container limit, and an
       * OOM-killed Prometheus stops delivering alerts (#1343) — so unbounded
       * labels are a monitoring-availability problem, not just a storage one.
       *
       * The name is still recorded on `graphql_operations_total`, now bounded by
       * `MetricsService.boundOperationName`, which is where the useful
       * per-operation counts live. Nothing queries the name on this histogram.
       */
      makeHistogramProvider({
        name: 'graphql_operation_duration_seconds',
        help: 'Duration of GraphQL operations in seconds (no operation_name label — see #1344)',
        labelNames: ['operation_type', 'service'],
        // Tighter buckets for GraphQL: same as HTTP for consistency
        buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
      }),
      /**
       * Source-store size and growth, per tier (#1278).
       *
       * Per tier rather than aggregated, because the two have different
       * retention policies — cited sources are immutable forever, bulk
       * snapshots are pruned to latest plus monthly — and an aggregate hides
       * which one is growing.
       *
       * Declared before the store has volume on purpose. Production backups
       * stopped on 2026-07-23 and went unnoticed for 49 days because nothing
       * measured freshness (#1217); a capacity decision should be read off a
       * graph rather than estimated.
       */
      /**
       * LLM phase timings and token counts (M2,
       * `docs/plans/ingestion-resource-lanes.md` §2).
       *
       * Ollama reports `load_duration`, `prompt_eval_duration` and
       * `eval_duration` on every response and the provider discarded two of
       * the three. Summed over a run and divided by wall clock, these give
       * the GPU idle fraction — Gate 0's exit metric — without a host GPU
       * exporter, root, or a third-party agent to licence-check.
       *
       * Buckets span 10ms to ~17min: a resident-model decode is tens of
       * milliseconds, while civics-glossary extraction is documented as
       * needing "20+ min where bio gen needs 2". Default buckets top out at
       * 10s and would put every extraction call in `+Inf`.
       *
       * Labels are `lane`, `model`, `phase` per §3. Low cardinality by
       * construction — two lanes, a handful of models, three phases (#1344).
       */
      makeHistogramProvider({
        name: 'llm_request_duration_seconds',
        help: 'Inference time by phase: model load, prefill, decode',
        labelNames: ['lane', 'model', 'phase'],
        buckets: [
          0.01, 0.05, 0.1, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600, 1200,
        ],
      }),
      makeCounterProvider({
        name: 'llm_tokens_total',
        help: 'Tokens processed by the LLM, by lane, model and direction',
        labelNames: ['lane', 'model', 'direction'],
      }),
      /**
       * Where a sync's wall clock actually goes (M1,
       * `docs/plans/ingestion-resource-lanes.md` §2).
       *
       * One histogram across every stage rather than a metric per stage, so
       * "which resource is the bottleneck" is one query with a `by (stage)`
       * rather than a dashboard that has to be edited whenever a stage is
       * added. `stage` is a closed set (`PipelineStage`), and the remaining
       * labels are bounded the same way: a handful of data types, two lanes,
       * a few models, and the hosts we own (#1344).
       *
       * Buckets reach 1200s for the same reason the llm histogram does — a
       * civics glossary extraction is documented at 20+ minutes, and default
       * buckets topping out at 10s would file nearly every ingestion stage
       * under `+Inf`, which answers nothing.
       *
       * `enableExemplars` is what will make a slow bucket clickable:
       * `withStage` attaches its OTel span's `trace_id`, so a p95 spike can
       * lead to the trace that produced it instead of to a guess.
       *
       * FOUR switches are required and only two are wired today. Done: this
       * flag plus the OpenMetrics content type above, and dev Prometheus's
       * `--enable-feature=exemplar-storage`. Not done: Grafana's
       * `exemplarTraceIdDestinations` names the label (added for dev in
       * `observability/.../datasources.yml`), and the PANEL ITSELF must carry
       * `"exemplar": true` on its target or Grafana never calls
       * `/api/v1/query_exemplars`. No dashboard queries this histogram yet —
       * §3 row 2 is the next milestone — so the exemplars are being stored
       * and nothing reads them. Said plainly here because "the link is
       * silently absent" is the failure mode of every one of the four.
       */
      makeHistogramProvider({
        name: 'pipeline_stage_duration_seconds',
        // `data_type` is in the label set but only the bills fetch path sets
        // it today: `pdf_parse`, `ocr` and `llm` are all reached through
        // shared code that cannot know its caller's data type, and a guessed
        // label is worse than an absent one. So the help text promises `stage`
        // and no more — `sum by (data_type)` currently returns one dominant
        // empty bucket, which a dashboard must not be built on until the
        // callers that DO know thread it down.
        help: 'Time spent in one pipeline stage, by stage',
        // `host` is declared for §7 and set by NOTHING yet — deliberately.
        // `os.hostname()` is the obvious source and the wrong one: in a
        // container it is the container id, which changes on every recreate,
        // so it would grow a new series set per deploy. §7 has to supply a
        // stable node identity first. An unset label costs no series, but it
        // will show as a blank option in a dashboard variable, so row
        // building should skip it until then.
        labelNames: ['stage', 'data_type', 'lane', 'model', 'host'],
        buckets: [
          0.01, 0.05, 0.1, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600, 1200,
        ],
        enableExemplars: true,
      }),
      /**
       * Item outcomes, for the throughput and failure-rate panels.
       *
       * Counted by the CALLER, not automatically per stage — most items pass
       * through several stages, and counting at each would multiply the item
       * count by the number of stages. `reason` carries why for `skipped` and
       * `failed`, which is the difference between "the sync did nothing" and
       * "the sync correctly skipped 4,000 unchanged rows".
       */
      makeCounterProvider({
        name: 'pipeline_items_total',
        help: 'Pipeline items by outcome: created, updated, skipped, failed',
        // `phase` OR `stage`, never both: the tracker sets `phase`, the
        // `withStage` path sets `stage`, and they are different series on one
        // counter. Exactly one writer per item — see `PipelineMetric`.
        labelNames: ['data_type', 'phase', 'stage', 'outcome', 'reason'],
      }),
      /**
       * Phases that gave up mid-run (`SyncAbortedError`), for row 1.
       *
       * Worth its own counter rather than a `reason` on the failed-item
       * count: an abort means the phase stopped, so the items after it were
       * never attempted and no failure count will ever mention them. A sync
       * that aborted at item 30 of 5,000 looks almost identical to a healthy
       * one in `pipeline_items_total` and nothing else distinguishes them.
       */
      makeCounterProvider({
        name: 'pipeline_phase_aborted_total',
        help: 'Sync phases abandoned after consecutive failures',
        labelNames: ['data_type', 'phase'],
      }),
      /**
       * Rows a prune deleted (F2), for the bulk-deletion alert in row 1.
       *
       * Deletion cascades — a bill takes its votes, co-authors and committee
       * assignments with it — so this is the one pipeline outcome that a
       * re-sync does not repair. It deserves a series of its own rather than
       * a `reason` on the item count.
       */
      makeCounterProvider({
        name: 'pipeline_rows_deleted_total',
        help: 'Rows deleted by a sync prune',
        labelNames: ['data_type'],
      }),
      /**
       * Batch inference's wait for the GPU (S7): enqueue to start on an
       * endpoint's lane queue. Buckets span a slot freed at once to a backlog
       * of large extractions.
       */
      makeHistogramProvider({
        name: 'lane_wait_seconds',
        help: 'Time a batch LLM call waited on its lane queue',
        labelNames: ['lane', 'endpoint'],
        buckets: [0.1, 1, 5, 15, 60, 300, 900, 1800, 3600],
      }),
      /**
       * Every BullMQ job, per queue (`createWorker`, via
       * `setDefaultWorkerMetrics` — bound by `WorkerMetricsBinding` below).
       * `WorkerMetrics` had no implementation before Phase B, so retries and
       * job times on every queue went unmeasured. `queue` is a closed set of
       * queue names plus one lane queue per GPU endpoint we own (#1344).
       */
      makeCounterProvider({
        name: 'bullmq_job_attempts_total',
        help: 'BullMQ job attempts by queue, trigger and outcome (success, retry, failed)',
        labelNames: ['queue', 'trigger', 'outcome'],
      }),
      makeHistogramProvider({
        name: 'bullmq_job_duration_seconds',
        help: 'BullMQ job run time, pickup to finish, by queue',
        labelNames: ['queue', 'trigger'],
        buckets: [
          0.05, 0.1, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600, 1800, 3600,
        ],
      }),
      /**
       * Queue backlog, sampled by `QueueDepthMetricsService` (region-worker).
       * The only view of work that is WAITING — the job metrics above see a
       * job once something has picked it up, so a queue with no consumer
       * anywhere (a `WORKER_QUEUES` typo) reads as idle on them.
       */
      makeGaugeProvider({
        name: 'bullmq_queue_jobs',
        help: 'Jobs in a BullMQ queue, by state (waiting, active, delayed, failed)',
        labelNames: ['queue', 'state'],
      }),
      makeGaugeProvider({
        name: 'bullmq_queue_oldest_waiting_seconds',
        help: 'Age of the oldest waiting job in a BullMQ queue (0 when none waits)',
        labelNames: ['queue'],
      }),
      /** The host memory gate (#1434) — see `HostMemoryMetric`. */
      makeCounterProvider({
        name: 'llm_host_gate_total',
        help: 'Host memory gate checks by outcome (admitted, deferred, probe_unreachable); a waiting job counts once per re-check',
        labelNames: ['model', 'outcome'],
      }),
      /** Reader-requested analysis (§5.2) — see `LazyAnalysisMetric`. */
      makeCounterProvider({
        name: 'lazy_analysis_requests_total',
        help: 'Reader requests for lazy analysis, by data type and result',
        labelNames: ['data_type', 'result'],
      }),
      makeHistogramProvider({
        name: 'lazy_analysis_ready_seconds',
        help: 'Time from a reader request to the analysis being written',
        labelNames: ['data_type'],
        buckets: [5, 15, 30, 60, 120, 300, 600, 1800],
      }),
      /** Where an archived PDF's text came from — see `PdfParseMetric`. */
      makeCounterProvider({
        name: 'pdf_parse_total',
        help: 'Archived-PDF parses by source (reused, lane, in_process) and completeness',
        labelNames: ['source', 'complete'],
      }),
      makeGaugeProvider({
        name: 'source_store_bytes',
        help: 'Bytes held by the source store, by tier and storage location',
        labelNames: ['tier', 'location'],
      }),
      makeGaugeProvider({
        name: 'source_store_objects',
        help: 'Artifacts held by the source store, by tier and state',
        labelNames: ['tier', 'state'],
      }),
      makeGaugeProvider({
        name: 'source_store_compression_ratio',
        help: 'Compression achieved at rest: logical bytes over stored bytes',
        labelNames: ['tier', 'method'],
      }),
      /**
       * Freshness of the measurement itself. A gauge that silently stops
       * updating reports its last value forever, which is how #1217 stayed
       * invisible for 49 days — the number looked fine because it was stale.
       */
      makeGaugeProvider({
        name: 'source_store_last_measured_timestamp_seconds',
        help: 'Unix time of the last successful source-store measurement',
        labelNames: ['tier'],
      }),
      /**
       * The epic's target property as a number (#1296, #1208): how many
       * published assertions lack primary evidence.
       *
       * Labelled by family and NOT aggregated, deliberately. Representative
       * bio claims cite structured fields rather than text, so that family is
       * 100% unevidenced by construction — an aggregate would let 751
       * structurally-unverifiable claims swamp the 469 that genuinely failed a
       * check, and the number would stop meaning anything.
       */
      makeGaugeProvider({
        name: 'claims_total',
        help: 'Claims recorded in the evidence graph, by subject family',
        labelNames: ['subject_type'],
      }),
      makeGaugeProvider({
        name: 'claims_unevidenced',
        help: 'Claims with no verified evidence, by subject family',
        labelNames: ['subject_type'],
      }),
      /**
       * Superseded generations retained by #1295. Published so history growth
       * across repeated model refreshes is WATCHED rather than discovered —
       * the same argument that put a freshness gauge next to the source store
       * after backups died unnoticed for 49 days (#1217).
       */
      makeGaugeProvider({
        name: 'claims_superseded',
        help: 'Claims retained as superseded generations, by subject family',
        labelNames: ['subject_type'],
      }),
      makeGaugeProvider({
        name: 'claim_evidence_state',
        help:
          'Evidence rows by verdict, by subject family and state. Counts ' +
          'EVIDENCE, not claims — it will not sum to claims_total, because a ' +
          'claim can carry several citations or none',
        labelNames: ['subject_type', 'state'],
      }),
      /**
       * Freshness of the measurement itself. A gauge that silently stops
       * updating reports its last value forever — the #1217 failure mode, and
       * the reason the failure path below never writes a zero.
       */
      makeGaugeProvider({
        name: 'claims_last_measured_timestamp_seconds',
        help: 'Unix time of the last successful claim-evidence measurement',
      }),
      /**
       * Region data against the quality bar (#1617), written after each
       * sync for the areas it touched: how many findings each check left,
       * by status and by whether the region's config explains them (a
       * declared gap or unavailable source). The rollout gate is
       * `status="FAIL", explained="false"` at zero.
       */
      makeGaugeProvider({
        name: 'region_quality_findings',
        help: 'Quality check findings by region, check, status and whether a declared gap explains them',
        labelNames: ['region', 'check', 'status', 'explained'],
      }),
      makeGaugeProvider({
        name: 'circuit_breaker_state',
        help: 'Circuit breaker state (0=closed, 0.5=half-open, 1=open)',
        labelNames: ['service', 'circuit_name'],
      }),
      makeCounterProvider({
        name: 'circuit_breaker_failures_total',
        help: 'Total circuit breaker failures',
        labelNames: ['service', 'circuit_name'],
      }),
      /**
       * The DB lane (`docs/plans/db-lane.md`). Replaces
       * `db_query_duration_seconds`, which was declared and never written —
       * two dashboards drew it as an empty panel. Prisma's own wait, query
       * and total histograms are republished at scrape time by
       * `DbLaneCollector`; these two are the parts Prisma does not keep.
       */
      makeCounterProvider({
        name: 'db_lane_busy_seconds_total',
        help: 'Seconds spent in SQL statements, by table and statement type',
        labelNames: ['table', 'statement'],
      }),
      makeGaugeProvider({
        name: 'db_lane_pool_size',
        help: "The Prisma connection pool size this process is bounded by; estimated=true when it is Prisma's num_cpus*2+1 default guessed from logical cores",
        labelNames: ['service', 'estimated'],
      }),
      // Federation subgraph metrics for measuring gateway-to-subgraph latency
      makeHistogramProvider({
        name: 'federation_subgraph_request_duration_seconds',
        help: 'Duration of federation subgraph requests in seconds',
        labelNames: ['subgraph'],
        buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
      }),
      // Database connection pool metrics (from Prisma metrics preview feature)
      /**
       * Petition scans that carry an embedding, against the total (#1220).
       *
       * A gauge rather than a counter because the question is a STATE — "how
       * much of the corpus is actually searchable right now" — and a counter
       * cannot answer it. Production ran for two weeks at 20 documents and 0
       * embedded with nothing surfacing: the per-scan skip was logged every
       * time, and nobody reads twenty log lines. An aggregate would have shown
       * a flat line beside a climbing skip counter on the first day.
       */
      makeGaugeProvider({
        name: 'documents_embedded_total',
        help: 'Documents with an embedding (searchable against filed measures)',
        labelNames: ['service', 'type'],
      }),
      makeGaugeProvider({
        name: 'documents_total',
        help: 'Documents of this type, embedded or not',
        labelNames: ['service', 'type'],
      }),
      makeGaugeProvider({
        name: 'db_pool_connections_open',
        help: 'Number of open database connections',
        labelNames: ['service'],
      }),
      makeGaugeProvider({
        name: 'db_pool_connections_idle',
        help: 'Number of idle database connections',
        labelNames: ['service'],
      }),
      makeGaugeProvider({
        name: 'db_pool_connections_busy',
        help: 'Number of busy database connections',
        labelNames: ['service'],
      }),
      // === Business Metrics: Document Processing Pipeline ===
      // @see https://github.com/OpusPopuli/opuspopuli/issues/308
      makeCounterProvider({
        name: 'document_scans_total',
        help: 'Total number of document scans processed',
        labelNames: ['service', 'document_type', 'status'],
      }),
      makeHistogramProvider({
        name: 'document_scan_duration_seconds',
        help: 'Duration of scan processing (upload + OCR) in seconds',
        labelNames: ['service', 'document_type'],
        buckets: [0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
      }),
      makeCounterProvider({
        name: 'ocr_extractions_total',
        help: 'Total OCR extraction attempts',
        labelNames: ['service', 'provider', 'status'],
      }),
      makeHistogramProvider({
        name: 'ocr_confidence',
        help: 'Distribution of OCR confidence scores (0-100)',
        labelNames: ['service', 'provider'],
        buckets: [10, 20, 30, 40, 50, 60, 70, 80, 90, 95, 100],
      }),
      makeHistogramProvider({
        // #1074: the distribution MIN_VERIFIED_SIMILARITY is tuned against.
        // The threshold was first set by guess at 0.82, which would have
        // verified nothing ever — correct matches measured 0.545 and 0.586.
        // Buckets are dense around the observed decision boundary because that
        // is the only region where the value of the threshold is decided.
        name: 'petition_retrieval_similarity',
        help: 'Cosine similarity of the best filed-measure match for a scan',
        labelNames: ['service', 'verified'],
        buckets: [
          0.1, 0.2, 0.3, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.8, 0.9,
        ],
      }),
      makeCounterProvider({
        name: 'petition_retrieval_total',
        help: 'Petition retrieval outcomes',
        labelNames: ['service', 'outcome'],
      }),
      makeCounterProvider({
        name: 'document_analyses_total',
        help: 'Total document analysis attempts',
        labelNames: ['service', 'document_type', 'status'],
      }),
      makeHistogramProvider({
        name: 'document_analysis_duration_seconds',
        help: 'Duration of AI document analysis in seconds',
        labelNames: ['service', 'document_type'],
        buckets: [0.5, 1, 2.5, 5, 10, 30, 60],
      }),
      makeCounterProvider({
        name: 'document_analysis_cache_hits_total',
        help: 'Total analysis cache hits',
        labelNames: ['service'],
      }),
      makeCounterProvider({
        name: 'document_analysis_cache_misses_total',
        help: 'Total analysis cache misses',
        labelNames: ['service'],
      }),
    ];

    return {
      module: MetricsModule,
      global: true, // Make MetricsService available throughout the application
      imports: [
        PrometheusModule.register({
          path: metricsPath,
          defaultMetrics: {
            enabled: defaultMetrics,
            config: {
              // Add service label to all default metrics
              labels: { service: options.serviceName },
            },
          },
        }),
      ],
      providers,
      // Every custom metric provider is exported, not just MetricsService.
      // `global: true` shares only what a module exports, so a service in
      // another module using @InjectMetric could not resolve the token at all
      // — Nest failed to construct it and the service refused to boot (#1278).
      // MetricsService worked only because it injects them from inside here.
      exports: [
        MetricsService,
        'METRICS_OPTIONS',
        ...providers
          .filter(
            (provider): provider is Extract<Provider, { provide: unknown }> =>
              typeof provider === 'object' && 'provide' in provider,
          )
          .map((provider) => provider.provide)
          .filter((token) => token !== APP_INTERCEPTOR),
      ],
    };
  }
}
