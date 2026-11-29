/**
 * ShapesPublisherService's orchestration, with the database, storage and
 * the live manifest read mocked. The real round trip through Postgres and
 * Supabase Storage is in
 * __tests__/integration/region/shapes-publisher.integration.spec.ts.
 */
import type { IStorageProvider } from '@opuspopuli/common';
import { type DbService, Prisma } from '@opuspopuli/relationaldb-provider';
import {
  MANIFEST_KEY,
  SHAPES_BUCKET,
  ShapesPublisherService,
  manifestFor,
  versionOf,
} from './shapes-publisher.service';

type StorageMock = Record<string, jest.Mock | undefined>;

const source = {
  sourceName: 'src',
  sourceUrl: 'https://example.gov/x',
  retrievedAt: new Date('2026-11-28T00:00:00Z'),
};
const row = (id: string, type: string, fipsCode: string | null) => ({
  frameKey: 'k',
  jurisdictionId: id,
  path: 'M0 0H1V1Z',
  insetPath: null,
  ...source,
  jurisdiction: { id, name: id, type, fipsCode },
});
const frameBase = {
  insetViewBox: [] as number[],
  projectionSrid: 3857,
  gapShare: null,
  overlapShare: null,
  bestEffort: null,
};
const regionFrame = {
  ...frameBase,
  frameKey: 'region',
  jurisdictionId: null,
  jurisdiction: null,
  viewBox: [0, 0, 1000, 1100],
  shapes: [
    row('ca-a', 'COUNTY', '06075'),
    row('ca-b', 'COUNTY', '06097'),
    row('sd-1', 'STATE_SENATE_DISTRICT', '06-1'),
  ],
};
const countyFrame = (id: string, fipsCode: string | null) => ({
  ...frameBase,
  frameKey: `county:${id}`,
  jurisdictionId: id,
  jurisdiction: { fipsCode },
  viewBox: [0, 0, 100, 100],
  shapes: [row(id, 'COUNTY', fipsCode)],
});

function setup(
  opts: {
    frames?: unknown[];
    locked?: boolean;
    /** The version the live manifest names; null when it can't be read. */
    live?: string | null;
    stale?: string[];
    storage?: StorageMock | null;
  } = {},
) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ locked: opts.locked ?? true }]),
    shapeFrame: {
      findMany: jest
        .fn()
        .mockResolvedValue(
          opts.frames ?? [
            regionFrame,
            countyFrame('ca-a', '06075'),
            countyFrame('ca-b', '06097'),
          ],
        ),
    },
  };
  // Recorded and pruned on the ordinary connection, never in the snapshot
  // transaction: the transaction has no shapePublication to call.
  const db = {
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    shapePublication: {
      upsert: jest.fn().mockResolvedValue({}),
      findMany: jest
        .fn()
        .mockResolvedValue((opts.stale ?? []).map((version) => ({ version }))),
      delete: jest.fn().mockResolvedValue({}),
    },
  };
  const storage: StorageMock | null =
    opts.storage === null
      ? null
      : {
          putStream: jest.fn().mockResolvedValue(undefined),
          ensureBucket: jest.fn().mockResolvedValue(true),
          getSignedUrl: jest.fn().mockResolvedValue('https://signed/manifest'),
          listFiles: jest.fn((_b: string, prefix: string) =>
            Promise.resolve({
              files: [{ key: `${prefix}/region-COUNTY.json` }],
            }),
          ),
          deleteFile: jest.fn().mockResolvedValue(true),
          ...opts.storage,
        };
  global.fetch = jest.fn(() =>
    Promise.resolve({
      ok: opts.live != null,
      json: () => Promise.resolve({ version: opts.live }),
    } as Response),
  ) as unknown as typeof fetch;

  const publisher = new ShapesPublisherService(
    db as unknown as DbService,
    storage as unknown as IStorageProvider | null,
  );
  return { db, tx, storage, publisher };
}

/** Keys written, in order. */
const keys = (storage: StorageMock | null) =>
  (storage?.putStream?.mock.calls ?? []).map((c) => c[1] as string);

describe('ShapesPublisherService (#1498)', () => {
  it('does nothing without a storage provider that takes server uploads', async () => {
    const none = setup({ storage: null });
    expect(await none.publisher.publish()).toMatchObject({
      skipped: 'no-storage',
    });
    expect(none.db.$transaction).not.toHaveBeenCalled();

    const readOnly = setup({ storage: { putStream: undefined } });
    expect(await readOnly.publisher.publish()).toMatchObject({
      skipped: 'no-storage',
    });
  });

  it('reads every frame in one repeatable-read snapshot, under a lock', async () => {
    const { publisher, db, tx } = setup();
    await publisher.publish();

    expect(db.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({ isolationLevel: 'RepeatableRead' }),
    );
    // The lock is the first statement, so the snapshot follows it.
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.shapeFrame.findMany.mock.invocationCallOrder[0],
    );
    expect(tx.shapeFrame.findMany).toHaveBeenCalledTimes(1);
  });

  it('steps aside while another service publishes', async () => {
    const { publisher, tx, storage } = setup({ locked: false });
    expect(await publisher.publish()).toMatchObject({ skipped: 'busy' });
    expect(tx.shapeFrame.findMany).not.toHaveBeenCalled();
    expect(storage?.putStream).not.toHaveBeenCalled();
  });

  it('does nothing before the first build', async () => {
    const { publisher, storage } = setup({ frames: [] });
    expect(await publisher.publish()).toMatchObject({ skipped: 'no-shapes' });
    expect(storage?.putStream).not.toHaveBeenCalled();
  });

  it('writes one file per region type and county, then the manifest last', async () => {
    const { publisher, storage, db } = setup();

    const result = await publisher.publish();

    const v = result.version!;
    expect(v).toMatch(/^[0-9a-f]{16}$/);
    expect(keys(storage)).toEqual([
      `${v}/county-06075.json`,
      `${v}/county-06097.json`,
      `${v}/region-COUNTY.json`,
      `${v}/region-STATE_SENATE_DISTRICT.json`,
      MANIFEST_KEY,
    ]);
    expect(storage?.ensureBucket).toHaveBeenCalledWith(SHAPES_BUCKET, false);
    expect(db.shapePublication.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ version: v, fileCount: 4 }),
      }),
    );
    expect(result).toMatchObject({ files: 4, pruned: 0 });
  });

  it('puts only its own layer in each region file', async () => {
    const { publisher, storage } = setup();
    await publisher.publish();

    const call = storage!.putStream!.mock.calls.find((c) =>
      String(c[1]).endsWith('region-COUNTY.json'),
    )!;
    const chunks: Buffer[] = [];
    for await (const chunk of call[2]()) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks);
    expect(body.byteLength).toBe(call[3].contentLength);
    const parsed = JSON.parse(body.toString('utf8'));
    expect(parsed.shapes.map((s: { type: string }) => s.type)).toEqual([
      'COUNTY',
      'COUNTY',
    ]);
  });

  it('lets the edge keep a version for a year and the manifest for a minute', async () => {
    const { publisher, storage } = setup();
    await publisher.publish();

    for (const c of storage!.putStream!.mock.calls) {
      expect(c[3].contentType).toBe('application/json');
      expect(c[3].cacheMaxAgeSeconds).toBe(
        c[1] === MANIFEST_KEY ? 60 : 31_536_000,
      );
    }
  });

  it('skips a version the live manifest already names, but keeps its record', async () => {
    const first = setup();
    const { version } = await first.publisher.publish();

    const again = setup({ live: version });
    expect(await again.publisher.publish()).toMatchObject({
      skipped: 'up-to-date',
      version,
    });
    expect(again.storage?.putStream).not.toHaveBeenCalled();
    expect(again.db.shapePublication.upsert).toHaveBeenCalled();
  });

  it('republishes when the live manifest is missing, even if the version was recorded', async () => {
    // The bucket was emptied behind the database: the record alone must not
    // keep the map pointing at files that are gone.
    const { publisher, storage } = setup({ live: null });
    await publisher.publish();
    expect(keys(storage)).toContain(MANIFEST_KEY);
  });

  it('republishes when the live manifest names another version', async () => {
    const { publisher, storage } = setup({ live: 'aaaaaaaaaaaaaaaa' });
    await publisher.publish();
    expect(keys(storage)).toContain(MANIFEST_KEY);
  });

  it('records nothing when the bucket is not usable, so the next run retries', async () => {
    const { publisher, db } = setup({
      storage: { ensureBucket: jest.fn().mockResolvedValue(false) },
    });

    await expect(publisher.publish()).rejects.toThrow(/unavailable/);
    expect(db.shapePublication.upsert).not.toHaveBeenCalled();
  });

  it('records nothing when an upload fails', async () => {
    const { publisher, db } = setup({
      storage: { putStream: jest.fn().mockRejectedValue(new Error('full')) },
    });

    await expect(publisher.publish()).rejects.toThrow('full');
    expect(db.shapePublication.upsert).not.toHaveBeenCalled();
  });

  it('prunes all but the newest two versions', async () => {
    const { publisher, storage, db } = setup({ stale: ['aaaa', 'bbbb'] });

    const result = await publisher.publish();

    expect(db.shapePublication.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 2 }),
    );
    expect(storage?.deleteFile).toHaveBeenCalledWith(
      SHAPES_BUCKET,
      'aaaa/region-COUNTY.json',
    );
    expect(db.shapePublication.delete).toHaveBeenCalledWith({
      where: { version: 'bbbb' },
    });
    expect(result.pruned).toBe(2);
  });

  it('keeps the record of a version it could not delete', async () => {
    const { publisher, db } = setup({
      stale: ['aaaa'],
      storage: { deleteFile: jest.fn().mockRejectedValue(new Error('locked')) },
    });

    expect((await publisher.publish()).pruned).toBe(0);
    expect(db.shapePublication.delete).not.toHaveBeenCalled();
  });

  it('stamps a version as newest when it is uploaded again, so pruning keeps it', async () => {
    const { publisher, db } = setup();
    await publisher.publish();
    expect(db.shapePublication.upsert.mock.calls[0][0].update).toEqual({
      publishedAt: expect.any(Date),
    });
  });

  it('leaves the time alone when only re-recording a live version', async () => {
    const first = setup();
    const { version } = await first.publisher.publish();
    const again = setup({ live: version });
    await again.publisher.publish();
    expect(again.db.shapePublication.upsert.mock.calls[0][0].update).toEqual(
      {},
    );
  });

  it.each(['P2002', 'P2034'])(
    'treats a concurrent publisher having recorded the row (%s) as done',
    async (code) => {
      const { publisher, db } = setup();
      db.shapePublication.upsert.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('conflict', {
          code,
          clientVersion: 'test',
        }),
      );
      await expect(publisher.publish()).resolves.toMatchObject({ files: 4 });
    },
  );

  it('lets a failed record delete fail the publish, rather than hide it', async () => {
    const { publisher, db } = setup({ stale: ['aaaa'] });
    db.shapePublication.delete.mockRejectedValueOnce(new Error('aborted'));

    await expect(publisher.publish()).rejects.toThrow('aborted');
  });

  it('never puts a FIPS that is not a plain code into a storage key', async () => {
    const { publisher, storage } = setup({
      frames: [
        regionFrame,
        countyFrame('ca-a', '06075'),
        countyFrame('evil', '../x'),
        countyFrame('none', null),
      ],
    });

    await publisher.publish();

    const counties = keys(storage).filter((k) => k.includes('county-'));
    expect(counties).toHaveLength(1);
    expect(counties[0]).toMatch(/county-06075\.json$/);
  });
});

describe('versionOf', () => {
  const files = (body: string) =>
    new Map([
      ['county-06075.json', '{"a":1}'],
      ['region-COUNTY.json', body],
    ]);

  it('is the same for the same bytes and different for any change', () => {
    expect(versionOf(files('{"b":2}'))).toBe(versionOf(files('{"b":2}')));
    expect(versionOf(files('{"b":2}'))).not.toBe(versionOf(files('{"b":3}')));
  });

  it('tells a renamed file from a moved byte', () => {
    const a = new Map([['ab', 'c']]);
    const b = new Map([['a', 'bc']]);
    expect(versionOf(a)).not.toBe(versionOf(b));
  });
});

describe('manifestFor', () => {
  it('maps each type and county to its versioned path', () => {
    const manifest = manifestFor(
      'abcdef0123456789',
      new Map([
        ['county-06075.json', '{}'],
        ['region-COUNTY.json', '{}'],
        ['region-CONGRESSIONAL_DISTRICT.json', '{}'],
      ]),
    );
    expect(manifest).toMatchObject({
      schema: 1,
      version: 'abcdef0123456789',
      region: {
        COUNTY: 'abcdef0123456789/region-COUNTY.json',
        CONGRESSIONAL_DISTRICT:
          'abcdef0123456789/region-CONGRESSIONAL_DISTRICT.json',
      },
      counties: { '06075': 'abcdef0123456789/county-06075.json' },
    });
  });
});
