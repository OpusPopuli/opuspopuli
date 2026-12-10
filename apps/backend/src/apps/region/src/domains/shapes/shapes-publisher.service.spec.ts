/**
 * ShapesPublisherService's orchestration, with the database, storage and
 * the live manifest read mocked. The real round trip through Postgres and
 * Supabase Storage is in
 * __tests__/integration/region/shapes-publisher.integration.spec.ts.
 */
import type { IStorageProvider } from '@opuspopuli/common';
import { type DbService, Prisma } from '@opuspopuli/relationaldb-provider';
import * as card from './county-card';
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

/** A county's threshold row, as the snapshot reads it (#1113). */
const threshold = (
  fips: string,
  votes: number,
  citation?: string,
  retrievedAt = new Date('2026-09-04T00:00:00Z'),
) => ({
  fips,
  gubernatorialVotes: votes,
  gubernatorialYear: 2022,
  sourceUrl: 'https://elections.example.gov/sov.xlsx',
  retrievedAt,
  legalBasisCitation: citation ?? null,
  legalBasisUrl: citation ? 'https://law.example.gov/100' : null,
  jurisdiction: { name: `County ${fips}` },
});

/** A state whose config declares its county initiative rule (#1559). */
const STATE_RULE = {
  fipsCode: '06',
  config: {
    dataSources: [
      {
        dataType: 'county_thresholds',
        url: 'https://elections.example.gov/sov.xlsx',
        bulk: { format: 'xlsx', xlsx: { sumAllValueColumns: true } },
        legalBasis: {
          citation: 'Example Elections Code §100',
          url: 'https://law.example.gov/100',
          share: 0.1,
          denominator: 'governor_votes',
        },
      },
    ],
  },
};

const json = (body: string) => ({
  body: Buffer.from(body, 'utf8'),
  contentType: 'application/json',
});

/** A publisher that can't find its card fonts. */
class FontlessPublisher extends ShapesPublisherService {
  protected override readonly fontDir = null;
}

function setup(
  opts: {
    frames?: unknown[];
    thresholds?: unknown[];
    fontless?: boolean;
    locked?: boolean;
    /** The version the live manifest names; null when it can't be read. */
    live?: string | null;
    stale?: string[];
    storage?: StorageMock | null;
    /** The state's configs; by default one declaring a 10% rule (#1559). */
    states?: unknown[];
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
    countyThreshold: {
      findMany: jest.fn().mockResolvedValue(opts.thresholds ?? []),
    },
    regionPlugin: {
      findMany: jest.fn().mockResolvedValue(opts.states ?? [STATE_RULE]),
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

  const Publisher = opts.fontless ? FontlessPublisher : ShapesPublisherService;
  const publisher = new Publisher(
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

describe('ShapesPublisherService share cards (#1113)', () => {
  const pngBody = async (storage: StorageMock | null, key: string) => {
    const call = storage!.putStream!.mock.calls.find((c) => c[1] === key)!;
    const chunks: Buffer[] = [];
    for await (const chunk of call[2]()) chunks.push(Buffer.from(chunk));
    return { body: Buffer.concat(chunks), options: call[3] };
  };

  it('draws no card for a county whose region declares no rule (#1559)', async () => {
    const { publisher, storage } = setup({
      thresholds: [threshold('06097', 197_454)],
      states: [],
    });

    const { version: v } = await publisher.publish();

    expect(keys(storage)).not.toContain(`${v}/card-06097.png`);
  });

  it('publishes one PNG card per county with a threshold, in the same version', async () => {
    const { publisher, storage } = setup({
      thresholds: [
        threshold('06097', 197_454, 'Example Elections Code §100'),
        threshold('06075', 301_466),
      ],
    });

    const { version: v, files } = await publisher.publish();

    expect(keys(storage)).toEqual([
      `${v}/card-06075.png`,
      `${v}/card-06097.png`,
      `${v}/county-06075.json`,
      `${v}/county-06097.json`,
      `${v}/region-COUNTY.json`,
      `${v}/region-STATE_SENATE_DISTRICT.json`,
      MANIFEST_KEY,
    ]);
    expect(files).toBe(6);

    const card = await pngBody(storage, `${v}/card-06097.png`);
    // The PNG signature, and the size a link preview expects.
    expect(card.body.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    expect(card.body.readUInt32BE(16)).toBe(1200);
    expect(card.body.readUInt32BE(20)).toBe(630);
    expect(card.options).toMatchObject({
      contentType: 'image/png',
      contentLength: card.body.byteLength,
      cacheMaxAgeSeconds: 31_536_000,
    });

    const manifest = JSON.parse(
      (await pngBody(storage, MANIFEST_KEY)).body.toString('utf8'),
    );
    expect(manifest.cards).toEqual({
      '06075': `${v}/card-06075.png`,
      '06097': `${v}/card-06097.png`,
    });
  });

  it('moves to a new version when a threshold changes, so no preview keeps the old figure', async () => {
    const before = await setup({
      thresholds: [threshold('06097', 197_454)],
    }).publisher.publish();
    const after = await setup({
      thresholds: [threshold('06097', 201_000)],
    }).publisher.publish();
    const same = await setup({
      thresholds: [threshold('06097', 197_454)],
    }).publisher.publish();

    expect(after.version).not.toBe(before.version);
    expect(same.version).toBe(before.version);
  });

  it('keeps the version when a sync reads the same votes again', async () => {
    // Every sync stamps a new retrievedAt; that alone must not move every
    // preview to a new address and prune the ones already shared.
    const first = await setup({
      thresholds: [threshold('06097', 197_454)],
    }).publisher.publish();
    const reread = await setup({
      thresholds: [
        threshold(
          '06097',
          197_454,
          undefined,
          new Date('2026-10-15T04:00:00Z'),
        ),
      ],
    }).publisher.publish();

    expect(reread.version).toBe(first.version);
  });

  it('still publishes the shapes when the fonts are missing, without cards', async () => {
    const { publisher, storage, tx } = setup({
      fontless: true,
      thresholds: [threshold('06097', 197_454)],
    });

    const result = await publisher.publish();

    expect(result.files).toBe(4);
    expect(keys(storage).some((k) => k.includes('card-'))).toBe(false);
    expect(tx.countyThreshold.findMany).not.toHaveBeenCalled();
    const manifest = JSON.parse(
      (await pngBody(storage, MANIFEST_KEY)).body.toString('utf8'),
    );
    expect(manifest).not.toHaveProperty('cards');
  });

  it('publishes the shapes without any cards when a render fails', async () => {
    const render = jest
      .spyOn(card, 'renderCountyCard')
      .mockResolvedValueOnce(Buffer.from('png'))
      .mockRejectedValueOnce(new Error('binding missing'));
    try {
      const { publisher, storage } = setup({
        thresholds: [threshold('06075', 100), threshold('06097', 100)],
      });

      const result = await publisher.publish();

      expect(result.files).toBe(4);
      expect(keys(storage).some((k) => k.includes('card-'))).toBe(false);
      expect(keys(storage)).toContain(MANIFEST_KEY);
    } finally {
      render.mockRestore();
    }
  });

  it('never puts a FIPS that is not a plain code into a card key', async () => {
    const { publisher, storage } = setup({
      thresholds: [threshold('../x', 100), threshold('06075', 100)],
    });
    await publisher.publish();
    const cards = keys(storage).filter((k) => k.includes('card-'));
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatch(/card-06075\.png$/);
  });
});

describe('versionOf', () => {
  const files = (body: string) =>
    new Map([
      ['county-06075.json', json('{"a":1}')],
      ['region-COUNTY.json', json(body)],
    ]);

  it('is the same for the same bytes and different for any change', () => {
    expect(versionOf(files('{"b":2}'))).toBe(versionOf(files('{"b":2}')));
    expect(versionOf(files('{"b":2}'))).not.toBe(versionOf(files('{"b":3}')));
  });

  it('tells a renamed file from a moved byte', () => {
    const a = new Map([['ab', json('c')]]);
    const b = new Map([['a', json('bc')]]);
    expect(versionOf(a)).not.toBe(versionOf(b));
  });
});

describe('manifestFor', () => {
  it('maps each type and county to its versioned path', () => {
    const manifest = manifestFor(
      'abcdef0123456789',
      new Map([
        ['card-06075.png', json('')],
        ['county-06075.json', json('{}')],
        ['region-COUNTY.json', json('{}')],
        ['region-CONGRESSIONAL_DISTRICT.json', json('{}')],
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
      cards: { '06075': 'abcdef0123456789/card-06075.png' },
    });
  });

  it('leaves cards out when there are none', () => {
    const manifest = manifestFor(
      'abcdef0123456789',
      new Map([['region-COUNTY.json', json('{}')]]),
    );
    expect(manifest).not.toHaveProperty('cards');
  });
});
