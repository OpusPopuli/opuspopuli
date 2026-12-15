import type { DbService, Prisma } from '@opuspopuli/relationaldb-provider';
import type { ILLMProvider } from '@opuspopuli/llm-provider';

import {
  KNOWLEDGE_LLM_DIGEST_COLUMNS,
  KnowledgeModelDigestRelabelService,
} from './model-digest-relabel.service';

const lane = (weights?: string, manifest?: string) =>
  ({
    getModelDigest: jest.fn().mockResolvedValue(weights),
    getManifestDigest: jest.fn().mockResolvedValue(manifest),
  }) as unknown as ILLMProvider;

describe('KnowledgeModelDigestRelabelService (#1591)', () => {
  const dbReturning = (rows: number) => {
    const tables: string[] = [];
    const db = {
      $executeRaw: jest.fn((q: Prisma.Sql) => {
        tables.push(q.text.split('"')[1]);
        return Promise.resolve(rows);
      }),
    };
    return { db: db as unknown as DbService, tables };
  };

  it('relabels every knowledge cache', async () => {
    const { db, tables } = dbReturning(2);
    const service = new KnowledgeModelDigestRelabelService(
      db,
      lane('w', 'm'),
      lane('w', 'm'),
    );

    await expect(service.relabel()).resolves.toBe(
      KNOWLEDGE_LLM_DIGEST_COLUMNS.length * 2,
    );
    expect(tables).toEqual(KNOWLEDGE_LLM_DIGEST_COLUMNS.map((c) => c.table));
  });

  it('starts in the background at bootstrap rather than holding boot', async () => {
    const { db } = dbReturning(0);
    const service = new KnowledgeModelDigestRelabelService(
      db,
      lane('w', 'm'),
      lane('w', 'm'),
    );
    const relabel = jest.spyOn(service, 'relabel');

    expect(service.onApplicationBootstrap()).toBeUndefined();
    expect(relabel).toHaveBeenCalledTimes(1);
    await relabel.mock.results[0].value;
  });

  it('logs, rather than leaving unhandled, anything that escapes', async () => {
    const { db } = dbReturning(0);
    const service = new KnowledgeModelDigestRelabelService(
      db,
      lane('w', 'm'),
      lane('w', 'm'),
    );
    const warn = jest
      .spyOn(
        (service as unknown as { logger: { warn: (m: string) => void } })
          .logger,
        'warn',
      )
      .mockImplementation(() => undefined);
    jest.spyOn(service, 'relabel').mockRejectedValue(new Error('boom'));

    service.onApplicationBootstrap();
    await new Promise((resolve) => setImmediate(resolve));

    expect(warn).toHaveBeenCalledWith('Model digest relabel failed: boom');
  });
});
