import { Logger } from '@nestjs/common';
import { RegionPluginService } from './region-plugin.service';

/**
 * The sources the region worker schedules a sync for. A source declared
 * unavailable (#1600) gets no scheduler: its job would fetch nothing and
 * still report success, every day.
 */
describe('RegionPluginService.getPluginDataSourceConfigs (#1600)', () => {
  const source = (dataType: string, unavailable?: object) => ({
    url: `https://example.gov/${dataType}`,
    dataType,
    contentGoal: dataType,
    ...(unavailable ? { unavailable } : {}),
  });
  const blocked = { reason: 'browser-check', checkedOn: '2026-12-19' };
  let built: RegionPluginService[] = [];

  const build = (rows: { name: string; config: unknown }[]) => {
    const db = {
      regionPlugin: { findMany: jest.fn().mockResolvedValue(rows) },
    };
    const service = new RegionPluginService(
      {} as never,
      {} as never,
      db as never,
    );
    built.push(service);
    return service;
  };

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    built.forEach((s) => s.onModuleDestroy());
    built = [];
    jest.restoreAllMocks();
  });

  it('leaves out sources declared unavailable', async () => {
    const service = build([
      {
        name: 'california-napa',
        config: {
          dataSources: [
            source('meetings'),
            source('campaign_finance', blocked),
          ],
        },
      },
    ]);

    const configs = await service.getPluginDataSourceConfigs();

    expect(configs).toHaveLength(1);
    expect(configs[0].sources.map((s) => s.dataType)).toEqual(['meetings']);
  });

  it('leaves out a region whose every source is unavailable', async () => {
    const service = build([
      {
        name: 'california-lake',
        config: { dataSources: [source('campaign_finance', blocked)] },
      },
      { name: 'california-sonoma', config: { dataSources: [source('bills')] } },
    ]);

    const configs = await service.getPluginDataSourceConfigs();

    expect(configs.map((c) => c.regionId)).toEqual(['california-sonoma']);
  });
});
