/**
 * The boot sync of region configs against a real database (#1645).
 *
 * One malformed county file used to stop every config from syncing: discovery
 * threw on the first bad file and the caller only warned. Now a bad file is
 * skipped on its own, the good ones are upserted, and a region whose file has
 * gone bad keeps the row it had rather than losing or corrupting it.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import type { DbService } from '@opuspopuli/relationaldb-provider';
import { RegionPluginService } from '../../../src/apps/region/src/domains/region-plugin.service';
import { cleanDatabase, disconnectDatabase, getDbService } from '../utils';

const pluginFile = (
  name: string,
  version: string,
  url = 'https://example.gov/measures',
) =>
  JSON.stringify({
    name,
    displayName: `${name} display`,
    description: `${name} config`,
    version,
    config: {
      regionId: name,
      regionName: name,
      description: `${name} civic data`,
      timezone: 'America/Los_Angeles',
      dataSources: [
        {
          url,
          dataType: 'propositions',
          contentGoal: 'Extract the ballot measures',
        },
      ],
    },
  });

describe('region config sync (#1645, real DB)', () => {
  let db: DbService;
  let dir: string;
  let service: RegionPluginService;
  const savedDir = process.env.REGION_CONFIGS_DIR;

  beforeAll(async () => {
    db = await getDbService();
  });

  beforeEach(async () => {
    await cleanDatabase();
    dir = await mkdtemp(join(tmpdir(), 'region-config-sync-it-'));
    process.env.REGION_CONFIGS_DIR = dir;
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    service = new RegionPluginService({} as never, {} as never, db);
  });

  afterEach(async () => {
    service.onModuleDestroy();
    jest.restoreAllMocks();
    if (savedDir === undefined) delete process.env.REGION_CONFIGS_DIR;
    else process.env.REGION_CONFIGS_DIR = savedDir;
    await rm(dir, { recursive: true, force: true });
  });

  afterAll(async () => {
    await disconnectDatabase();
  });

  const sync = () =>
    (
      service as unknown as { syncRegionConfigs(): Promise<void> }
    ).syncRegionConfigs();

  it('upserts the good config when another file is malformed', async () => {
    await writeFile(join(dir, 'good.json'), pluginFile('test-good', '1.0.0'));
    await writeFile(join(dir, 'bad.json'), '{ "name": "test-bad", }');

    await sync();

    const rows = await db.regionPlugin.findMany({
      select: { name: true, version: true, pluginType: true, enabled: true },
    });
    expect(rows).toEqual([
      {
        name: 'test-good',
        version: '1.0.0',
        pluginType: 'declarative',
        enabled: false,
      },
    ]);
  });

  it('keeps the stored row of a region whose file now fails the full check', async () => {
    await writeFile(join(dir, 'a.json'), pluginFile('test-a', '1.0.0'));
    await sync();

    // The next release breaks test-a's file (an http source) and fixes nothing else.
    await writeFile(
      join(dir, 'a.json'),
      pluginFile('test-a', '2.0.0', 'http://example.gov/measures'),
    );
    await writeFile(join(dir, 'b.json'), pluginFile('test-b', '1.0.0'));
    await sync();

    const rows = await db.regionPlugin.findMany({
      select: { name: true, version: true, config: true },
      orderBy: { name: 'asc' },
    });
    expect(rows.map((r) => [r.name, r.version])).toEqual([
      ['test-a', '1.0.0'],
      ['test-b', '1.0.0'],
    ]);
    const stored = rows[0].config as { dataSources: { url: string }[] };
    expect(stored.dataSources[0].url).toBe('https://example.gov/measures');
  });
});
