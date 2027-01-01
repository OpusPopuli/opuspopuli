import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { RegionPluginService } from './region-plugin.service';

/**
 * The boot sync of the packaged region configs (#1645). A bad file is skipped
 * and named; the rest still sync. Before, the first bad file threw, nothing
 * synced, and one WARN line was the only sign.
 *
 * Real files and the real `ConfigValidator`; only the database is a stub.
 */
describe('RegionPluginService region config sync (#1645)', () => {
  const pluginFile = (name: string, url = 'https://example.gov/measures') =>
    JSON.stringify({
      name,
      displayName: name,
      description: `${name} config`,
      version: '1.0.0',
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

  let dir: string;
  let upsert: jest.Mock;
  let errors: string[];
  let logs: string[];
  let service: RegionPluginService;
  const savedDir = process.env.REGION_CONFIGS_DIR;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'region-config-sync-'));
    process.env.REGION_CONFIGS_DIR = dir;
    upsert = jest.fn().mockResolvedValue({});
    errors = [];
    logs = [];
    jest.spyOn(Logger.prototype, 'error').mockImplementation((m: unknown) => {
      errors.push(String(m));
    });
    jest.spyOn(Logger.prototype, 'log').mockImplementation((m: unknown) => {
      logs.push(String(m));
    });
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    service = new RegionPluginService(
      {} as never,
      {} as never,
      { regionPlugin: { upsert } } as never,
    );
  });

  afterEach(async () => {
    service.onModuleDestroy();
    jest.restoreAllMocks();
    if (savedDir === undefined) delete process.env.REGION_CONFIGS_DIR;
    else process.env.REGION_CONFIGS_DIR = savedDir;
    await rm(dir, { recursive: true, force: true });
  });

  const sync = () =>
    (
      service as unknown as { syncRegionConfigs(): Promise<void> }
    ).syncRegionConfigs();
  const upserted = () =>
    upsert.mock.calls.map(
      ([arg]) => (arg as { where: { name: string } }).where.name,
    );

  it('syncs the good configs when one file is invalid JSON', async () => {
    await writeFile(join(dir, 'a.json'), pluginFile('california-a'));
    await writeFile(join(dir, 'b.json'), '{ "name": "trailing", }');
    await writeFile(join(dir, 'c.json'), pluginFile('california-c'));

    await sync();

    expect(upserted().sort()).toEqual(['california-a', 'california-c']);
    expect(errors).toEqual([
      'Skipped invalid region config b.json: Invalid JSON in region config file: b.json',
    ]);
    expect(logs).toContain(
      `Synced 2 region config(s) from ${dir}; skipped 1 invalid: b.json`,
    );
  });

  it('skips a config that fails the full check, not only the shape check', async () => {
    await writeFile(join(dir, 'good.json'), pluginFile('california-good'));
    // Passes the old shape check; the validator refuses a plain-http source.
    await writeFile(
      join(dir, 'alpine.json'),
      pluginFile('california-alpine', 'http://example.gov/elections'),
    );

    await sync();

    expect(upserted()).toEqual(['california-good']);
    expect(errors).toEqual([
      'Skipped invalid region config alpine.json: config.dataSources[0].url: URL should use HTTPS for data source websites',
    ]);
  });

  it('writes the same row fields as before, enabling only federal on create', async () => {
    await writeFile(join(dir, 'federal.json'), pluginFile('federal'));

    await sync();

    const [arg] = upsert.mock.calls[0] as [
      {
        update: Record<string, unknown>;
        create: Record<string, unknown>;
      },
    ];
    expect(arg.update).toMatchObject({
      displayName: 'federal',
      description: 'federal config',
      version: '1.0.0',
      pluginType: 'declarative',
      parentRegionId: null,
      fipsCode: null,
    });
    expect(arg.update).not.toHaveProperty('enabled');
    expect(arg.create).toMatchObject({ name: 'federal', enabled: true });
    expect(logs).toContain(`Synced 1 region config(s) from ${dir}`);
  });

  it('logs at ERROR, not WARN, when the sync itself fails', async () => {
    await writeFile(join(dir, 'a.json'), pluginFile('california-a'));
    upsert.mockRejectedValueOnce(new Error('db down'));

    await expect(sync()).resolves.toBeUndefined();

    expect(errors).toEqual([
      `Failed to sync region configs from ${dir}: db down`,
    ]);
  });
});
