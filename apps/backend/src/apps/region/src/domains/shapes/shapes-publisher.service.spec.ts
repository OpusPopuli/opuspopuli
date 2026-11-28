/**
 * ShapesPublisherService's orchestration, with the database, the shape
 * queries and storage mocked. The real round trip through Supabase Storage
 * is in __tests__/integration/region/shapes-publisher.integration.spec.ts.
 */
import type { IStorageProvider } from '@opuspopuli/common';
import type { DbService } from '@opuspopuli/relationaldb-provider';
import type { ShapesQueryService } from './shapes-query.service';
import {
  MANIFEST_KEY,
  SHAPES_BUCKET,
  ShapesPublisherService,
  manifestFor,
  versionOf,
} from './shapes-publisher.service';

type StorageMock = Record<string, jest.Mock | undefined>;

const REGION = { viewBox: [0, 0, 1000, 1100], shapes: [{ id: 'ca' }] };
const county = (fips: string) => ({ fips, viewBox: [0, 0, 10, 10] });

function setup(
  opts: {
    types?: string[];
    fips?: (string | null)[];
    latest?: string | null;
    stale?: string[];
    storage?: Record<string, jest.Mock | undefined> | null;
  } = {},
) {
  const db = {
    jurisdictionShape: {
      findMany: jest.fn().mockResolvedValue(
        (opts.types ?? ['COUNTY']).map((type) => ({
          jurisdiction: { type },
        })),
      ),
    },
    shapeFrame: {
      findMany: jest.fn().mockResolvedValue(
        (opts.fips ?? ['06075', '06097']).map((fipsCode) => ({
          jurisdiction: { fipsCode },
        })),
      ),
    },
    shapePublication: {
      findFirst: jest
        .fn()
        .mockResolvedValue(opts.latest ? { version: opts.latest } : null),
      findMany: jest
        .fn()
        .mockResolvedValue((opts.stale ?? []).map((version) => ({ version }))),
      upsert: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
    },
  };
  const query = {
    regionShapes: jest.fn().mockResolvedValue(REGION),
    countyShapes: jest.fn((fips: string) => Promise.resolve(county(fips))),
  };
  const storage: StorageMock | null =
    opts.storage === null
      ? null
      : {
          putStream: jest.fn().mockResolvedValue(undefined),
          ensureBucket: jest.fn().mockResolvedValue(true),
          listFiles: jest.fn((_b: string, prefix: string) =>
            Promise.resolve({
              files: [{ key: `${prefix}/region-COUNTY.json` }],
            }),
          ),
          deleteFile: jest.fn().mockResolvedValue(true),
          ...opts.storage,
        };
  const publisher = new ShapesPublisherService(
    db as unknown as DbService,
    query as unknown as ShapesQueryService,
    storage as unknown as IStorageProvider | null,
  );
  return { db, query, storage, publisher };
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

    const readOnly = setup({ storage: { putStream: undefined } });
    expect(await readOnly.publisher.publish()).toMatchObject({
      skipped: 'no-storage',
    });
  });

  it('does nothing before the first build', async () => {
    const { publisher, storage } = setup({ types: [] });
    expect(await publisher.publish()).toMatchObject({ skipped: 'no-shapes' });
    expect(storage?.putStream).not.toHaveBeenCalled();
  });

  it('writes every file under its version, then the manifest last', async () => {
    const { publisher, storage, db } = setup();

    const result = await publisher.publish();

    const v = result.version!;
    expect(v).toMatch(/^[0-9a-f]{16}$/);
    expect(keys(storage)).toEqual([
      `${v}/county-06075.json`,
      `${v}/county-06097.json`,
      `${v}/region-COUNTY.json`,
      MANIFEST_KEY,
    ]);
    expect(storage?.ensureBucket).toHaveBeenCalledWith(SHAPES_BUCKET, false);
    expect(db.shapePublication.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ version: v, fileCount: 3 }),
      }),
    );
    expect(result).toMatchObject({ files: 3, pruned: 0 });
  });

  it('lets the edge keep a version for a year and the manifest for a minute', async () => {
    const { publisher, storage } = setup();
    await publisher.publish();

    const options = storage!.putStream!.mock.calls.map(
      (c) => [c[1], c[3].cacheMaxAgeSeconds, c[3].contentType] as const,
    );
    for (const [key, maxAge, type] of options) {
      expect(type).toBe('application/json');
      expect(maxAge).toBe(key === MANIFEST_KEY ? 60 : 31_536_000);
    }
  });

  it('streams the exact bytes it declares', async () => {
    const { publisher, storage } = setup();
    await publisher.publish();

    const [, , open, opts] = storage!.putStream!.mock.calls[2];
    const chunks: Buffer[] = [];
    for await (const chunk of open()) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks);
    expect(body.byteLength).toBe(opts.contentLength);
    expect(JSON.parse(body.toString('utf8'))).toEqual(REGION);
  });

  it('skips a version already published', async () => {
    const first = setup();
    const { version } = await first.publisher.publish();

    const again = setup({ latest: version });
    expect(await again.publisher.publish()).toMatchObject({
      skipped: 'up-to-date',
      version,
    });
    expect(again.storage?.putStream).not.toHaveBeenCalled();
    expect(again.db.shapePublication.upsert).not.toHaveBeenCalled();
  });

  it('records nothing when the bucket cannot be made, so the next run retries', async () => {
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

    const result = await publisher.publish();

    expect(result.pruned).toBe(0);
    expect(db.shapePublication.delete).not.toHaveBeenCalled();
  });

  it('never puts a FIPS that is not a plain code into a storage key', async () => {
    const { publisher, query } = setup({ fips: ['06075', '../x', null] });

    await publisher.publish();

    expect(query.countyShapes).toHaveBeenCalledTimes(1);
    expect(query.countyShapes).toHaveBeenCalledWith('06075');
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
