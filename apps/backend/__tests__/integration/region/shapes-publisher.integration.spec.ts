/**
 * ShapesPublisherService against real Postgres and real Supabase Storage
 * (#1498).
 *
 * What the map depends on, and no mock can show: that the files land, that a
 * reader with no credentials can GET them through Kong's public-object route
 * (the path the node's tunnel exposes), and that Storage serves the
 * max-age the publisher asked for — the edge caches by that header.
 *
 * Storage has no `_test` twin the way Postgres does, so this writes to a
 * throwaway bucket and removes it afterwards, never to the real `shapes`.
 * Skipped when the dev stack's Storage isn't configured.
 */

import { randomBytes } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import type { IStorageProvider } from '@opuspopuli/common';
import { DbService } from '@opuspopuli/relationaldb-provider';
import { SupabaseStorageProvider } from '@opuspopuli/storage-provider';
import {
  REGION_FRAME,
  countyFrameKey,
} from '../../../src/apps/region/src/domains/shapes/shapes-builder.service';
import {
  MANIFEST_KEY,
  ShapesPublisherService,
  type ShapesManifest,
} from '../../../src/apps/region/src/domains/shapes/shapes-publisher.service';
import { cleanDatabase, disconnectDatabase, getDbService } from '../utils';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const describeWithStorage =
  SUPABASE_URL && SERVICE_KEY ? describe : describe.skip;

const BUCKET = `shapes-test-${randomBytes(4).toString('hex')}`;

/** The publisher, pointed at the throwaway bucket. */
class TestPublisher extends ShapesPublisherService {
  protected readonly bucket = BUCKET;
}

/** A reader's GET of a published file: no credentials, as through the tunnel. */
/** Empties the throwaway bucket behind the database's back. */
const emptyBucket = () =>
  fetch(`${SUPABASE_URL}/storage/v1/bucket/${BUCKET}/empty`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY! },
  });

const read = (key: string) =>
  fetch(`${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${key}`);

async function seed(db: DbService, districtPath: string): Promise<void> {
  await db.jurisdiction.create({
    data: {
      id: 'county-a',
      name: 'County A',
      type: 'COUNTY',
      level: 'COUNTY',
      stateCode: 'ZZ',
      fipsCode: '99001',
    },
  });
  await db.jurisdiction.create({
    data: {
      id: 'district-a1',
      name: 'District 1',
      type: 'COUNTY_SUPERVISOR_DISTRICT',
      level: 'COUNTY',
      stateCode: 'ZZ',
      fipsCode: '9900101',
    },
  });
  const source = {
    sourceName: 'Test source',
    sourceUrl: 'https://example.gov/layer',
    retrievedAt: new Date('2026-11-28T00:00:00Z'),
  };
  await db.shapeFrame.create({
    data: {
      frameKey: REGION_FRAME,
      viewBox: [0, 0, 1000, 1000],
      insetViewBox: [],
      projectionSrid: 3857,
      fingerprint: 'fp',
      shapes: {
        create: [
          { jurisdictionId: 'county-a', path: 'M0 0H10V10Z', ...source },
        ],
      },
    },
  });
  await db.shapeFrame.create({
    data: {
      frameKey: countyFrameKey('county-a'),
      jurisdictionId: 'county-a',
      viewBox: [0, 0, 1000, 800],
      insetViewBox: [],
      projectionSrid: 3857,
      gapShare: 0,
      overlapShare: 0,
      bestEffort: false,
      shapes: {
        create: [
          { jurisdictionId: 'county-a', path: 'M0 0H10V10Z', ...source },
          { jurisdictionId: 'district-a1', path: districtPath, ...source },
        ],
      },
    },
  });
}

describeWithStorage('ShapesPublisherService — integration (#1498)', () => {
  let db: DbService;
  let storage: IStorageProvider;
  let publisher: ShapesPublisherService;

  beforeAll(async () => {
    db = await getDbService();
    const config = new ConfigService({
      supabase: { url: SUPABASE_URL, serviceRoleKey: SERVICE_KEY },
    });
    // Two @nestjs/config copies resolve here (backend's and the package's);
    // the provider reads only `get`, which both have.
    storage = new SupabaseStorageProvider(config as never);
    publisher = new TestPublisher(db, storage);
  });

  beforeEach(async () => {
    await cleanDatabase();
  });

  afterAll(async () => {
    // Empty and drop the throwaway bucket through Storage's own API;
    // Supabase refuses to drop a bucket that still holds objects.
    const admin = {
      Authorization: `Bearer ${SERVICE_KEY}`,
      apikey: SERVICE_KEY!,
    };
    await fetch(`${SUPABASE_URL}/storage/v1/bucket/${BUCKET}/empty`, {
      method: 'POST',
      headers: admin,
    });
    await fetch(`${SUPABASE_URL}/storage/v1/bucket/${BUCKET}`, {
      method: 'DELETE',
      headers: admin,
    });
    await cleanDatabase();
    await disconnectDatabase();
  });

  it('publishes files a reader with no credentials can GET, with the cache lifetimes asked for', async () => {
    await seed(db, 'M0 0H5V5Z');

    const result = await publisher.publish();
    expect(result).toMatchObject({ files: 2, pruned: 0 });

    const manifestRes = await read(MANIFEST_KEY);
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers.get('cache-control')).toContain('max-age=60');
    const manifest = (await manifestRes.json()) as ShapesManifest;
    expect(manifest.version).toBe(result.version);

    const countyRes = await read(manifest.counties['99001']);
    expect(countyRes.status).toBe(200);
    expect(countyRes.headers.get('cache-control')).toContain(
      'max-age=31536000',
    );
    expect(countyRes.headers.get('content-type')).toContain('application/json');
    const county = await countyRes.json();
    expect(county).toMatchObject({
      fips: '99001',
      viewBox: [0, 0, 1000, 800],
      outline: { jurisdictionId: 'county-a' },
      districts: [{ jurisdictionId: 'district-a1', path: 'M0 0H5V5Z' }],
    });

    const regionRes = await read(manifest.region.COUNTY);
    expect(regionRes.status).toBe(200);
    expect(await regionRes.json()).toMatchObject({
      viewBox: [0, 0, 1000, 1000],
      shapes: [{ fipsCode: '99001' }],
    });
  });

  it("publishes a county's share card as a PNG beside its shapes (#1113)", async () => {
    await seed(db, 'M0 0H5V5Z');
    // The card's figure is computed under the county's state's rule (#1559).
    await db.regionPlugin.upsert({
      where: { name: 'test-state' },
      update: {},
      create: {
        name: 'test-state',
        displayName: 'Test State',
        version: '1.0.0',
        enabled: true,
        fipsCode: '99',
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
      },
    });
    await db.countyThreshold.create({
      data: {
        fips: '99001',
        gubernatorialVotes: 12_345,
        gubernatorialYear: 2022,
        sourceUrl: 'https://elections.example.gov/sov.xlsx',
        retrievedAt: new Date('2026-09-04T00:00:00Z'),
        legalBasisCitation: 'Example Elections Code §100',
        legalBasisUrl: 'https://law.example.gov/100',
      },
    });

    const result = await publisher.publish();
    expect(result).toMatchObject({ files: 3 });

    const manifest = (await (
      await read(MANIFEST_KEY)
    ).json()) as ShapesManifest;
    expect(manifest.cards).toEqual({
      '99001': `${result.version}/card-99001.png`,
    });
    const cardRes = await read(manifest.cards!['99001']);
    expect(cardRes.status).toBe(200);
    expect(cardRes.headers.get('content-type')).toContain('image/png');
    expect(cardRes.headers.get('cache-control')).toContain('max-age=31536000');
    const png = Buffer.from(await cardRes.arrayBuffer());
    expect(png.readUInt32BE(16)).toBe(1200);
    expect(png.readUInt32BE(20)).toBe(630);
  });

  it('answers a missing file with a real 404, which the edge does not keep', async () => {
    const res = await read('0000000000000000/county-00000.json');
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it('skips an unchanged build, and keeps only the newest two versions', async () => {
    await seed(db, 'M0 0H5V5Z');
    const first = await publisher.publish();
    expect((await publisher.publish()).skipped).toBe('up-to-date');

    // Two more builds with different bytes: the first version is pruned.
    await db.jurisdictionShape.update({
      where: {
        frameKey_jurisdictionId: {
          frameKey: countyFrameKey('county-a'),
          jurisdictionId: 'district-a1',
        },
      },
      data: { path: 'M0 0H6V6Z' },
    });
    const second = await publisher.publish();
    await db.jurisdictionShape.update({
      where: {
        frameKey_jurisdictionId: {
          frameKey: countyFrameKey('county-a'),
          jurisdictionId: 'district-a1',
        },
      },
      data: { path: 'M0 0H7V7Z' },
    });
    const third = await publisher.publish();

    expect(new Set([first.version, second.version, third.version]).size).toBe(
      3,
    );
    expect(third.pruned).toBe(1);
    expect(
      (await db.shapePublication.findMany()).map((p) => p.version).sort(),
    ).toEqual([second.version, third.version].sort());

    const gone = await read(`${first.version}/county-99001.json`);
    expect(gone.status).toBeGreaterThanOrEqual(400);
    const kept = await read(`${second.version}/county-99001.json`);
    expect(kept.status).toBe(200);
  });
  it('republishes when storage lost the files, though the version is recorded', async () => {
    await seed(db, 'M0 0H5V5Z');
    const first = await publisher.publish();
    await emptyBucket();
    expect((await read(MANIFEST_KEY)).status).toBeGreaterThanOrEqual(400);

    const again = await publisher.publish();

    expect(again.skipped).toBeUndefined();
    expect(again.version).toBe(first.version);
    const manifest = (await (
      await read(MANIFEST_KEY)
    ).json()) as ShapesManifest;
    expect(manifest.version).toBe(first.version);
    expect((await read(manifest.counties['99001'])).status).toBe(200);
  });

  it('lets one of two concurrent publishers through, and the manifest names the current shapes', async () => {
    // Bytes no earlier test published, so this is a new version.
    await seed(db, 'M0 0H9V9Z');
    const other = new TestPublisher(db, storage);

    const results = await Promise.all([publisher.publish(), other.publish()]);

    // One uploads. The other either finds the lock held, or runs after and
    // finds the live manifest already current; never a second upload.
    const published = results.filter((r) => !r.skipped);
    expect(published).toHaveLength(1);
    const otherOutcome = results.find((r) => r.skipped)?.skipped;
    expect(['busy', 'up-to-date']).toContain(otherOutcome);
    const manifest = (await (
      await read(MANIFEST_KEY)
    ).json()) as ShapesManifest;
    expect(manifest.version).toBe(published[0].version);
  });
});
