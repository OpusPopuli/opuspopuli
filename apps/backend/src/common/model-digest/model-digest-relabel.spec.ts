import type { Prisma } from '@opuspopuli/relationaldb-provider';

import {
  type DigestSource,
  mergePairs,
  relabelColumns,
  relabelModelDigests,
  relabelPair,
  resolvePair,
} from './model-digest-relabel';

const MANIFEST = 'e7a64ff1' + '0'.repeat(56);
const WEIGHTS = '5c19f628' + '1'.repeat(56);

/** Records each UPDATE's SQL and bound values; answers with `rows`. */
function fakeDb(rows: number | ((values: unknown[]) => number) = 0) {
  const calls: { sql: string; values: unknown[] }[] = [];
  return {
    calls,
    $executeRaw: jest.fn((query: Prisma.Sql) => {
      calls.push({ sql: query.text, values: query.values });
      return Promise.resolve(
        typeof rows === 'function' ? rows(query.values) : rows,
      );
    }),
  };
}

const logger = () => ({ log: jest.fn(), warn: jest.fn() });

const source = (
  weights: string | undefined,
  manifest: string | undefined,
): DigestSource => ({
  getModelDigest: () => Promise.resolve(weights),
  getManifestDigest: () => Promise.resolve(manifest),
});

describe('relabelPair', () => {
  it('pairs a resolved manifest with its weights', () => {
    expect(relabelPair(WEIGHTS, MANIFEST)).toEqual({
      kind: 'pair',
      pair: { manifest: MANIFEST, weights: WEIGHTS },
    });
  });

  it.each([
    [undefined, MANIFEST, 'weights digest unresolved'],
    ['', MANIFEST, 'weights digest unresolved'],
    [WEIGHTS, undefined, 'manifest digest unresolved'],
    [WEIGHTS, WEIGHTS, 'digests already agree'],
  ])(
    'skips weights=%p manifest=%p — never writes an unknown',
    (w, m, reason) => {
      expect(relabelPair(w, m)).toEqual({ kind: 'skip', reason });
    },
  );
});

describe('resolvePair', () => {
  it('treats a provider without a manifest digest as unresolved', async () => {
    await expect(
      resolvePair({ getModelDigest: () => Promise.resolve(WEIGHTS) }),
    ).resolves.toEqual({ kind: 'skip', reason: 'manifest digest unresolved' });
  });

  it('treats a throwing lookup as unresolved, not as a failure', async () => {
    await expect(
      resolvePair({
        getModelDigest: () => Promise.reject(new Error('down')),
        getManifestDigest: () => Promise.resolve(MANIFEST),
      }),
    ).resolves.toEqual({ kind: 'skip', reason: 'weights digest unresolved' });
  });
});

describe('mergePairs', () => {
  it('collapses two lanes on the same model into one pair', () => {
    const pair = { manifest: MANIFEST, weights: WEIGHTS };
    expect(mergePairs([pair, { ...pair }])).toEqual({
      pairs: [pair],
      conflicts: [],
    });
  });

  it('keeps distinct models apart', () => {
    const a = { manifest: 'm-a', weights: 'w-a' };
    const b = { manifest: 'm-b', weights: 'w-b' };
    expect(mergePairs([a, b]).pairs).toEqual([a, b]);
  });

  it('drops a manifest that resolved to two different weights', () => {
    expect(
      mergePairs([
        { manifest: MANIFEST, weights: 'w-1' },
        { manifest: MANIFEST, weights: 'w-2' },
        { manifest: MANIFEST, weights: 'w-1' },
      ]),
    ).toEqual({ pairs: [], conflicts: [MANIFEST] });
  });
});

describe('relabelColumns', () => {
  it('updates only rows at the manifest digest, with bound values', async () => {
    const db = fakeDb(3);

    const counts = await relabelColumns(
      db,
      [{ table: 'civics_blocks', column: 'llm_digest' }],
      [{ manifest: MANIFEST, weights: WEIGHTS }],
    );

    expect(counts.get('civics_blocks.llm_digest')).toBe(3);
    expect(db.calls).toHaveLength(1);
    expect(db.calls[0].sql).toBe(
      'UPDATE "civics_blocks" SET "llm_digest" = $1 WHERE "llm_digest" = $2',
    );
    expect(db.calls[0].values).toEqual([WEIGHTS, MANIFEST]);
  });

  it('applies every pair to every column and sums per column', async () => {
    const db = fakeDb((values) => (values[1] === 'm-a' ? 2 : 1));

    const counts = await relabelColumns(
      db,
      [
        { table: 'bills', column: 'ai_summary_llm_digest' },
        { table: 'minutes', column: 'summary_llm_digest' },
      ],
      [
        { manifest: 'm-a', weights: 'w-a' },
        { manifest: 'm-b', weights: 'w-b' },
      ],
    );

    expect(db.calls).toHaveLength(4);
    expect([...counts]).toEqual([
      ['bills.ai_summary_llm_digest', 3],
      ['minutes.summary_llm_digest', 3],
    ]);
  });

  it.each([['bills; DROP TABLE x'], ['"bills"'], ['Bills'], ['']])(
    'refuses an identifier that is not plain snake_case: %p',
    async (table) => {
      const db = fakeDb();
      await expect(
        relabelColumns(
          db,
          [{ table, column: 'llm_digest' }],
          [{ manifest: 'm', weights: 'w' }],
        ),
      ).rejects.toThrow('Not a safe SQL identifier');
      expect(db.$executeRaw).not.toHaveBeenCalled();
    },
  );
});

describe('relabelModelDigests', () => {
  const columns = [{ table: 'civics_blocks', column: 'llm_digest' }];

  it('relabels and logs counts and digest prefixes, never rows', async () => {
    const db = fakeDb(5);
    const log = logger();

    const total = await relabelModelDigests(db, log, [
      { name: 'region llm', sources: [source(WEIGHTS, MANIFEST)], columns },
    ]);

    expect(total).toBe(5);
    expect(log.log).toHaveBeenCalledWith(
      expect.stringContaining('5 row(s) moved'),
    );
    expect(log.log).toHaveBeenCalledWith(
      expect.stringContaining('e7a64ff10000→5c19f6281111'),
    );
    expect(log.log).toHaveBeenCalledWith(
      expect.stringContaining('civics_blocks.llm_digest=5'),
    );
  });

  it('writes nothing when either digest is unresolved', async () => {
    const db = fakeDb(5);
    const log = logger();

    const total = await relabelModelDigests(db, log, [
      {
        name: 'region llm',
        sources: [source(undefined, MANIFEST), source(WEIGHTS, undefined)],
        columns,
      },
    ]);

    expect(total).toBe(0);
    expect(db.$executeRaw).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'Model digest relabel (region llm): weights digest unresolved; nothing relabelled',
      ),
    );
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'Model digest relabel (region llm): manifest digest unresolved',
      ),
    );
  });

  it('only notes, not warns, when the digests already agree', async () => {
    const db = fakeDb(5);
    const log = logger();

    await relabelModelDigests(db, log, [
      { name: 'llm', sources: [source(WEIGHTS, WEIGHTS)], columns },
    ]);

    expect(db.$executeRaw).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.log).toHaveBeenCalledWith(
      'Model digest relabel (llm): digests already agree',
    );
  });

  it('warns on a conflicting manifest and does not apply it', async () => {
    const db = fakeDb(5);
    const log = logger();

    await relabelModelDigests(db, log, [
      {
        name: 'region llm',
        sources: [source('w-1', MANIFEST), source('w-2', MANIFEST)],
        columns,
      },
    ]);

    expect(db.$executeRaw).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining('two different weights digests'),
    );
  });

  it('never throws: a DB failure is logged and the next group still runs', async () => {
    const db = fakeDb();
    db.$executeRaw
      .mockRejectedValueOnce(new Error('connection reset'))
      .mockResolvedValueOnce(2);
    const log = logger();

    const total = await relabelModelDigests(db, log, [
      { name: 'llm', sources: [source(WEIGHTS, MANIFEST)], columns },
      { name: 'embeddings', sources: [source('w-e', 'm-e')], columns },
    ]);

    expect(total).toBe(2);
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining('(llm) failed'),
    );
  });

  it('logs a zero count without listing columns when nothing matched', async () => {
    const db = fakeDb(0);
    const log = logger();

    await relabelModelDigests(db, log, [
      { name: 'llm', sources: [source(WEIGHTS, MANIFEST)], columns },
    ]);

    const line = log.log.mock.calls.at(-1)?.[0] as string;
    expect(line).toContain('0 row(s) moved');
    expect(line).not.toContain('civics_blocks.llm_digest=');
  });
});
