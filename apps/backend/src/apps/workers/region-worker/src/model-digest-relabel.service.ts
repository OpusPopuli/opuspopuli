import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { DbService } from '@opuspopuli/relationaldb-provider';
import { EmbeddingsService } from '@opuspopuli/embeddings-provider';
import type { ILLMProvider } from '@opuspopuli/llm-provider';

import {
  type DigestColumn,
  relabelModelDigests,
} from 'src/common/model-digest/model-digest-relabel';

/** Every region-owned column that records an LLM's digest. */
export const REGION_LLM_DIGEST_COLUMNS: readonly DigestColumn[] = [
  { table: 'bills', column: 'ai_summary_llm_digest' },
  { table: 'legislative_committees', column: 'description_llm_digest' },
  { table: 'legislative_committees', column: 'activity_summary_llm_digest' },
  { table: 'minutes', column: 'summary_llm_digest' },
  { table: 'propositions', column: 'analysis_llm_digest' },
  { table: 'representatives', column: 'bio_llm_digest' },
  { table: 'representatives', column: 'committees_summary_llm_digest' },
  { table: 'representatives', column: 'activity_summary_llm_digest' },
  { table: 'civics_blocks', column: 'llm_digest' },
  { table: 'glossary_entries', column: 'llm_digest' },
];

/** Region-owned columns that record the EMBEDDINGS model's digest. */
export const REGION_EMBEDDING_DIGEST_COLUMNS: readonly DigestColumn[] = [
  { table: 'propositions', column: 'embedding_model_digest' },
];

/**
 * Relabels the region context's model digests from Ollama's manifest digest
 * to the weights digest, once, at region-worker startup (#1591; the rule is
 * in `model-digest-relabel.ts`).
 *
 * Why here, and why `onModuleInit`:
 *
 * - The region-worker is the process that judges these outputs' currency —
 *   every generator's `selectStale`/`isCurrent` and the embedding backfill
 *   run in its queue processors, and it writes these columns. The region
 *   API service enqueues syncs to it, and its only inline generation is an
 *   operator's forced regenerate, which does not consult currency. So the
 *   worker is the one place an un-relabelled row could be mistaken for stale.
 * - Every processor starts its BullMQ `Worker` (and the scheduler its
 *   startup job) in `onApplicationBootstrap`. Nest finishes every
 *   `onModuleInit` before the first `onApplicationBootstrap`, so awaiting the
 *   relabel here means no job can assess a row before it has been relabelled.
 *   The DB connects in `DbService.onModuleInit`, which runs first (its module
 *   is a dependency of this one).
 *
 * Both LLM lanes are asked: they can run different models, and a manifest
 * digest names exactly one build, so applying each lane's pair to every LLM
 * column relabels precisely the rows that build produced.
 *
 * Never fails the boot (see `relabelModelDigests`). After the first run it is
 * a few no-op UPDATEs per start.
 *
 * Known gaps, deliberately not relabelled (they hash the digest in and do not
 * store its inputs, so they cannot be recomputed):
 * - `civics_page_extractions.skip_key` — each page re-extracts once (~24 on
 *   UAT). Civics extraction is greedy, so the blocks come back the same.
 * - `minutes.summary_failed_key` — a failing summary's attempt counter
 *   restarts once, bounded by its 3-attempt limit.
 */
@Injectable()
export class RegionModelDigestRelabelService implements OnModuleInit {
  private readonly logger = new Logger(RegionModelDigestRelabelService.name);

  constructor(
    private readonly db: DbService,
    @Inject('LLM_ANALYSIS_PROVIDER') private readonly analysis: ILLMProvider,
    @Inject('LLM_INGESTION_PROVIDER') private readonly ingestion: ILLMProvider,
    private readonly embeddings: EmbeddingsService,
  ) {}

  async onModuleInit(): Promise<void> {
    await relabelModelDigests(this.db, this.logger, [
      {
        name: 'region llm',
        sources: [this.analysis, this.ingestion],
        columns: REGION_LLM_DIGEST_COLUMNS,
      },
      {
        name: 'region embeddings',
        sources: [this.embeddings],
        columns: REGION_EMBEDDING_DIGEST_COLUMNS,
      },
    ]);
  }
}
