import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { DbService } from '@opuspopuli/relationaldb-provider';
import type { ILLMProvider } from '@opuspopuli/llm-provider';

import {
  type DigestColumn,
  relabelModelDigests,
} from 'src/common/model-digest/model-digest-relabel';

/** Every knowledge-owned column that records an LLM's digest. */
export const KNOWLEDGE_LLM_DIGEST_COLUMNS: readonly DigestColumn[] = [
  { table: 'bill_relevance_cache', column: 'llm_digest' },
  { table: 'proposition_relevance_cache', column: 'llm_digest' },
  { table: 'representative_relevance_cache', column: 'llm_digest' },
  { table: 'committee_relevance_cache', column: 'llm_digest' },
  { table: 'briefing_summary_cache', column: 'llm_digest' },
];

/**
 * Relabels the knowledge context's model digests from Ollama's manifest
 * digest to the weights digest, once, at knowledge-service startup (#1591;
 * the rule is in `model-digest-relabel.ts`).
 *
 * Why here: the knowledge service is the subgraph that owns these caches and
 * writes the briefing summary; the llm-rerank-worker writes the relevance
 * caches with the same `LLM_ANALYSIS_PROVIDER`. One place per context is
 * enough, and these digests are receipts only — no knowledge cache judges
 * currency by its digest — so nothing here has to finish before any job
 * runs. That is also why it runs in the background rather than holding the
 * subgraph's boot on an Ollama round-trip. A row the worker writes meanwhile
 * already carries the weights digest, which the relabel's `WHERE` never
 * matches.
 */
@Injectable()
export class KnowledgeModelDigestRelabelService implements OnApplicationBootstrap {
  private readonly logger = new Logger(KnowledgeModelDigestRelabelService.name);

  constructor(
    private readonly db: DbService,
    @Inject('LLM_ANALYSIS_PROVIDER') private readonly analysis: ILLMProvider,
    @Inject('LLM_INGESTION_PROVIDER') private readonly ingestion: ILLMProvider,
  ) {}

  onApplicationBootstrap(): void {
    // Not awaited — see the class comment. relabelModelDigests never throws;
    // the catch is for anything that escapes it, so it cannot go unhandled.
    this.relabel().catch((error: unknown) =>
      this.logger.warn(
        `Model digest relabel failed: ${(error as Error).message}`,
      ),
    );
  }

  relabel(): Promise<number> {
    return relabelModelDigests(this.db, this.logger, [
      {
        name: 'knowledge llm',
        sources: [this.analysis, this.ingestion],
        columns: KNOWLEDGE_LLM_DIGEST_COLUMNS,
      },
    ]);
  }
}
