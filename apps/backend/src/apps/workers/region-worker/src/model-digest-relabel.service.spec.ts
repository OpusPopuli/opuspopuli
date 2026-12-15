import type { DbService, Prisma } from '@opuspopuli/relationaldb-provider';
import type { EmbeddingsService } from '@opuspopuli/embeddings-provider';
import type { ILLMProvider } from '@opuspopuli/llm-provider';

import {
  REGION_EMBEDDING_DIGEST_COLUMNS,
  REGION_LLM_DIGEST_COLUMNS,
  RegionModelDigestRelabelService,
} from './model-digest-relabel.service';

const digests = (weights?: string, manifest?: string) => ({
  getModelDigest: jest.fn().mockResolvedValue(weights),
  getManifestDigest: jest.fn().mockResolvedValue(manifest),
});

describe('RegionModelDigestRelabelService (#1591)', () => {
  const run = async (
    analysis: ReturnType<typeof digests>,
    ingestion: ReturnType<typeof digests>,
    embeddings: ReturnType<typeof digests>,
  ) => {
    const updates: { sql: string; values: unknown[] }[] = [];
    const db = {
      $executeRaw: jest.fn((q: Prisma.Sql) => {
        updates.push({ sql: q.text, values: q.values });
        return Promise.resolve(0);
      }),
    };
    await new RegionModelDigestRelabelService(
      db as unknown as DbService,
      analysis as unknown as ILLMProvider,
      ingestion as unknown as ILLMProvider,
      embeddings as unknown as EmbeddingsService,
    ).onModuleInit();
    return updates;
  };

  it('relabels LLM columns with the lanes’ pairs and the embedding column with the embedder’s', async () => {
    const updates = await run(
      digests('w-big', 'm-big'),
      digests('w-small', 'm-small'),
      digests('w-embed', 'm-embed'),
    );

    // Two distinct lane models × every LLM column, plus one embedding pair.
    expect(updates).toHaveLength(REGION_LLM_DIGEST_COLUMNS.length * 2 + 1);
    const embedding = updates.filter((u) => u.values[1] === 'm-embed');
    expect(embedding).toHaveLength(1);
    expect(embedding[0].sql).toContain('"propositions"');
    expect(embedding[0].sql).toContain('"embedding_model_digest"');
    expect(
      updates.filter((u) => u.sql.includes('embedding_model_digest')),
    ).toHaveLength(REGION_EMBEDDING_DIGEST_COLUMNS.length);
  });

  it('applies one pair when both lanes run the same model', async () => {
    const updates = await run(
      digests('w', 'm'),
      digests('w', 'm'),
      digests(undefined, undefined),
    );
    expect(updates).toHaveLength(REGION_LLM_DIGEST_COLUMNS.length);
  });

  it('writes nothing when no digest resolves', async () => {
    const updates = await run(
      digests(undefined, 'm'),
      digests('w', undefined),
      digests(undefined, undefined),
    );
    expect(updates).toEqual([]);
  });
});
