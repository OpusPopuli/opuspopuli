import { Test, TestingModule } from '@nestjs/testing';
import { Logger } from '@nestjs/common';
import { createMock } from '@golevelup/ts-jest';

import {
  RegionSyncScheduler,
  SCHEDULER_RECONCILE_MS,
} from './region-sync.scheduler';
import { QueueService } from '@opuspopuli/queue-provider';
import { PipelineJobService } from 'src/apps/region/src/domains/pipeline-job.service';
import { RegionDomainService } from 'src/apps/region/src/domains/region.service';
import { cronWindowHours, staggeredCron } from './cadence.utils';

const meetings = {
  url: 'https://example.com/meetings',
  dataType: 'meetings' as never,
  contentGoal: 'meetings',
  syncCadence: '0 2 * * *',
};

describe('RegionSyncScheduler', () => {
  let scheduler: RegionSyncScheduler;
  let queueService: jest.Mocked<QueueService>;
  let regionService: jest.Mocked<RegionDomainService>;

  function buildModule(env: Record<string, string> = {}) {
    Object.assign(process.env, env);

    const mockQueue = createMock<QueueService>();
    const mockJobs = createMock<PipelineJobService>();
    const mockRegion = createMock<RegionDomainService>();

    mockQueue.upsertScheduler.mockResolvedValue(undefined);
    mockQueue.enqueue.mockResolvedValue('bullmq-job-1');
    mockQueue.listSchedulers.mockResolvedValue([]);
    mockQueue.removeScheduler.mockResolvedValue(undefined);
    mockJobs.create.mockResolvedValue({ id: 'job-uuid' });
    mockRegion.getPluginDataSourceConfigs.mockResolvedValue([]);

    return Test.createTestingModule({
      providers: [
        RegionSyncScheduler,
        { provide: QueueService, useValue: mockQueue },
        { provide: PipelineJobService, useValue: mockJobs },
        { provide: RegionDomainService, useValue: mockRegion },
      ],
    }).compile();
  }

  beforeEach(async () => {
    delete process.env.REGION_SYNC_CRON_ENABLED;
    delete process.env.REGION_SYNC_RUN_ON_STARTUP;

    const module: TestingModule = await buildModule();
    scheduler = module.get<RegionSyncScheduler>(RegionSyncScheduler);
    queueService = module.get(QueueService);
    regionService = module.get(RegionDomainService);
  });

  afterEach(() => {
    scheduler.onModuleDestroy();
    delete process.env.REGION_SYNC_CRON_ENABLED;
    delete process.env.REGION_SYNC_RUN_ON_STARTUP;
  });

  it('is defined', () => {
    expect(scheduler).toBeDefined();
  });

  describe('onApplicationBootstrap', () => {
    // The default mock returns [] — no plugins, no sources at all.
    it('falls back to daily-cron only when there are no data sources', async () => {
      await scheduler.onApplicationBootstrap();

      expect(queueService.upsertScheduler).toHaveBeenCalledWith(
        'region-sync',
        'daily-cron',
        '0 2 * * *',
        expect.objectContaining({ triggerSource: 'cron' }),
      );
    });

    // #1184. This previously keyed off "no source declares a cadence", so a
    // region whose sources declared none fell through the per-source loop
    // (each `if (source.syncCadence)` skipped) AND was denied the fallback
    // as soon as any OTHER region declared one. It registered nothing and
    // said nothing. Sonoma shipped enabled in that state and never synced.
    it('registers per-source schedulers for a region with no cadences, rather than falling back', async () => {
      regionService.getPluginDataSourceConfigs.mockResolvedValueOnce([
        {
          regionId: 'california',
          sources: [
            {
              url: 'https://example.com/bills',
              dataType: 'bills' as never,
              contentGoal: 'bills',
              syncCadence: '0 2 * * *',
            },
          ],
        },
        {
          regionId: 'california-sonoma',
          sources: [
            {
              url: 'https://example.com/meetings',
              dataType: 'meetings' as never,
              contentGoal: 'meetings',
              // no syncCadence — the Sonoma shape
            },
          ],
        },
      ]);

      await scheduler.onApplicationBootstrap();

      const keys = queueService.upsertScheduler.mock.calls.map((c) => c[1]);
      expect(keys).toContain('california-sonoma-meetings-cron');
      // and NOT the blanket fallback, which would sync everything
      expect(keys).not.toContain('daily-cron');
    });

    it('registers per-source schedulers when syncCadence is configured', async () => {
      regionService.getPluginDataSourceConfigs.mockResolvedValueOnce([
        {
          regionId: 'california',
          sources: [
            {
              url: 'https://example.com',
              dataType: 'meetings' as never,
              contentGoal: 'meetings',
              syncCadence: '0 2 * * *',
            },
            {
              url: 'https://example.com/props',
              dataType: 'propositions' as never,
              contentGoal: 'props',
              syncCadence: '0 2 * * 0',
            },
          ],
        },
      ]);

      await scheduler.onApplicationBootstrap();

      const meetingsCron = staggeredCron('0 2 * * *', 'california-meetings', 4);
      const propsCron = staggeredCron(
        '0 2 * * 0',
        'california-propositions',
        4,
      );

      expect(queueService.upsertScheduler).toHaveBeenCalledWith(
        'region-sync',
        'california-meetings-cron',
        meetingsCron,
        expect.objectContaining({
          triggerSource: 'cron',
          regionId: 'california',
          dataTypes: ['meetings'],
        }),
      );
      expect(queueService.upsertScheduler).toHaveBeenCalledWith(
        'region-sync',
        'california-propositions-cron',
        propsCron,
        expect.objectContaining({
          triggerSource: 'cron',
          regionId: 'california',
          dataTypes: ['propositions'],
        }),
      );
    });

    it('registers a status-scan scheduler when bills source has statusScanCadence (#689)', async () => {
      regionService.getPluginDataSourceConfigs.mockResolvedValueOnce([
        {
          regionId: 'california',
          sources: [
            {
              url: 'https://leginfo.example.com',
              dataType: 'bills' as never,
              contentGoal: 'bills',
              syncCadence: '0 2 * * *',
              statusScanCadence: '0 2 * * 0',
            },
          ],
        },
      ]);

      await scheduler.onApplicationBootstrap();

      // The daily sync, the weekly status-scan, and the daily redraw check.
      expect(queueService.upsertScheduler).toHaveBeenCalledTimes(3);

      const calls = queueService.upsertScheduler.mock.calls;
      const statusScanCall = calls.find(
        (c) => c[1] === 'california-bills-status-scan-cron',
      );
      expect(statusScanCall).toBeDefined();
      expect(statusScanCall![3]).toEqual(
        expect.objectContaining({
          regionId: 'california',
          dataTypes: ['bills'],
          forceStatusRecheck: true,
        }),
      );
    });

    it('does not register a status-scan scheduler for non-bills sources', async () => {
      regionService.getPluginDataSourceConfigs.mockResolvedValueOnce([
        {
          regionId: 'california',
          sources: [
            {
              url: 'https://example.com/meetings',
              dataType: 'meetings' as never,
              contentGoal: 'meetings',
              syncCadence: '0 2 * * *',
              // statusScanCadence is meaningless for non-bills; ignored
              statusScanCadence: '0 2 * * 0',
            },
          ],
        },
      ]);

      await scheduler.onApplicationBootstrap();

      // The daily syncCadence scheduler and the redraw check — no status-scan.
      expect(queueService.upsertScheduler).toHaveBeenCalledTimes(2);
      expect(queueService.upsertScheduler).toHaveBeenCalledWith(
        'region-sync',
        'california-meetings-cron',
        expect.any(String),
        expect.any(Object),
      );
    });

    // Replaces "skips sources without syncCadence" (#1184). Skipping was the
    // bug: a configured source that never runs is not a deliberate choice,
    // and the skip was silent. It now defaults to the daily cron and says so.
    it('defaults a source with no syncCadence instead of skipping it', async () => {
      regionService.getPluginDataSourceConfigs.mockResolvedValueOnce([
        {
          regionId: 'california',
          sources: [
            {
              url: 'https://example.com',
              dataType: 'meetings' as never,
              contentGoal: 'meetings',
              syncCadence: '0 5 * * *',
            },
            {
              url: 'https://example.com/props',
              dataType: 'propositions' as never,
              contentGoal: 'props',
              // no syncCadence
            },
          ],
        },
      ]);

      await scheduler.onApplicationBootstrap();

      expect(queueService.upsertScheduler).toHaveBeenCalledTimes(3);

      const byKey = Object.fromEntries(
        queueService.upsertScheduler.mock.calls.map((c) => [c[1], c[2]]),
      );
      expect(byKey).toHaveProperty('california-propositions-cron');
      // Explicit cadence still honoured (hour 5), default applied to the other
      // (hour 2). Both are staggered, minute and hour (#1640), so compare with
      // the stagger of each.
      expect(byKey['california-meetings-cron']).toBe(
        staggeredCron('0 5 * * *', 'california-meetings', 4),
      );
      expect(byKey['california-propositions-cron']).toBe(
        staggeredCron('0 2 * * *', 'california-propositions', 4),
      );
    });

    // syncCadence is an optional string from JSON, so "" is reachable.
    // `??` would pass it through to staggeredCron as an invalid pattern;
    // the default must treat empty as absent, matching the warn's own check.
    it('treats an empty-string cadence as absent, not as a pattern', async () => {
      regionService.getPluginDataSourceConfigs.mockResolvedValueOnce([
        {
          regionId: 'california-sonoma',
          sources: [
            {
              url: 'https://example.com/meetings',
              dataType: 'meetings' as never,
              contentGoal: 'meetings',
              syncCadence: '',
            },
          ],
        },
      ]);

      await scheduler.onApplicationBootstrap();

      const cron = queueService.upsertScheduler.mock.calls[0][2];
      expect(cron).toMatch(/^\d+ 2 \* \* \*$/);
    });

    it('warns when it defaults a cadence, so the config author can see it', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      regionService.getPluginDataSourceConfigs.mockResolvedValueOnce([
        {
          regionId: 'california-sonoma',
          sources: [
            {
              url: 'https://example.com/props',
              dataType: 'propositions' as never,
              contentGoal: 'props',
            },
          ],
        },
      ]);

      await scheduler.onApplicationBootstrap();

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('declares no syncCadence'),
      );
      warn.mockRestore();
    });

    it('continues registering remaining sources when one upsert fails', async () => {
      regionService.getPluginDataSourceConfigs.mockResolvedValueOnce([
        {
          regionId: 'california',
          sources: [
            {
              url: 'https://example.com/meetings',
              dataType: 'meetings' as never,
              contentGoal: 'meetings',
              syncCadence: '0 2 * * *',
            },
            {
              url: 'https://example.com/props',
              dataType: 'propositions' as never,
              contentGoal: 'props',
              syncCadence: '0 2 * * 0',
            },
          ],
        },
      ]);

      queueService.upsertScheduler
        .mockRejectedValueOnce(new Error('Redis unavailable'))
        .mockResolvedValue(undefined);

      await expect(scheduler.onApplicationBootstrap()).resolves.not.toThrow();
      expect(queueService.upsertScheduler).toHaveBeenCalledTimes(3);
    });

    // #1639: the failed key used to drop out of the set that stale removal
    // spares, so a transient Redis error deleted the working scheduler.
    it('keeps the existing scheduler whose upsert failed', async () => {
      regionService.getPluginDataSourceConfigs.mockResolvedValueOnce([
        { regionId: 'california', sources: [meetings] },
      ]);
      queueService.listSchedulers.mockResolvedValueOnce([
        { id: 'california-meetings-cron', pattern: '33 2 * * *', next: null },
      ]);
      queueService.upsertScheduler.mockRejectedValueOnce(
        new Error('Redis unavailable'),
      );

      await scheduler.onApplicationBootstrap();

      expect(queueService.removeScheduler).not.toHaveBeenCalled();
    });

    it('checks daily, just after the UTC day turns, whether a map has taken effect (#1494)', async () => {
      regionService.getPluginDataSourceConfigs.mockResolvedValueOnce([
        {
          regionId: 'california',
          sources: [
            {
              url: 'https://example.com/meetings',
              dataType: 'meetings' as never,
              contentGoal: 'meetings',
              syncCadence: '0 2 * * *',
            },
          ],
        },
      ]);

      await scheduler.onApplicationBootstrap();

      const redraw = queueService.upsertScheduler.mock.calls.find(
        (c) => c[1] === 'boundaries-redraw-cron',
      );
      expect(redraw?.[2]).toBe('15 0 * * *');
      // Unforced: the boundaries stay loaded; only a changed build redraws.
      expect(redraw?.[3]).toEqual(
        expect.objectContaining({ dataTypes: ['boundaries'] }),
      );
      expect(redraw?.[3]).not.toHaveProperty('force');
    });

    it('removes stale scheduler keys not in the active config', async () => {
      regionService.getPluginDataSourceConfigs.mockResolvedValueOnce([
        {
          regionId: 'california',
          sources: [
            {
              url: 'https://example.com',
              dataType: 'meetings' as never,
              contentGoal: 'meetings',
              syncCadence: '0 2 * * *',
            },
          ],
        },
      ]);

      queueService.listSchedulers.mockResolvedValueOnce([
        { id: 'california-meetings-cron', pattern: '33 2 * * *', next: null },
        { id: 'california-old-data-cron', pattern: '0 3 * * *', next: null },
      ]);

      await scheduler.onApplicationBootstrap();

      expect(queueService.removeScheduler).toHaveBeenCalledWith(
        'region-sync',
        'california-old-data-cron',
      );
      expect(queueService.removeScheduler).not.toHaveBeenCalledWith(
        'region-sync',
        'california-meetings-cron',
      );
    });

    it('skips scheduler registration when REGION_SYNC_CRON_ENABLED=false', async () => {
      const module = await buildModule({ REGION_SYNC_CRON_ENABLED: 'false' });
      const s = module.get<RegionSyncScheduler>(RegionSyncScheduler);
      const qs = module.get(QueueService) as jest.Mocked<QueueService>;

      await s.onApplicationBootstrap();

      expect(qs.upsertScheduler).not.toHaveBeenCalled();
    });

    it('enqueues a startup job when REGION_SYNC_RUN_ON_STARTUP=true', async () => {
      const module = await buildModule({ REGION_SYNC_RUN_ON_STARTUP: 'true' });
      const s = module.get<RegionSyncScheduler>(RegionSyncScheduler);
      const qs = module.get(QueueService) as jest.Mocked<QueueService>;
      const pj = module.get(
        PipelineJobService,
      ) as jest.Mocked<PipelineJobService>;

      await s.onApplicationBootstrap();

      expect(pj.create).toHaveBeenCalledWith(
        expect.objectContaining({ triggerSource: 'startup' }),
      );
      expect(qs.enqueue).toHaveBeenCalledWith(
        'region-sync',
        expect.objectContaining({ triggerSource: 'startup' }),
        expect.objectContaining({
          jobId: expect.stringMatching(/^startup-\d{8}$/),
        }),
      );
    });

    it('does not enqueue startup job when REGION_SYNC_RUN_ON_STARTUP=false', async () => {
      await scheduler.onApplicationBootstrap();
      expect(queueService.enqueue).not.toHaveBeenCalled();
    });
  });
});

describe('RegionSyncScheduler — reconcile (#1639)', () => {
  let scheduler: RegionSyncScheduler;
  let queue: jest.Mocked<QueueService>;
  let region: jest.Mocked<RegionDomainService>;

  const state = { regionId: 'california', sources: [meetings] };
  const county = { regionId: 'california-sonoma', sources: [meetings] };

  /** Redis as it stands after `configs` were applied. */
  function held(...keys: string[]) {
    return keys.map((id) => ({
      id,
      pattern:
        id === 'boundaries-redraw-cron'
          ? '15 0 * * *'
          : staggeredCron('0 2 * * *', id.replace(/-cron$/, ''), 4),
      next: null,
    }));
  }

  const upserted = () => queue.upsertScheduler.mock.calls.map((c) => c[1]);

  beforeEach(async () => {
    delete process.env.REGION_SYNC_CRON_ENABLED;
    delete process.env.REGION_SYNC_RUN_ON_STARTUP;
    const mockQueue = createMock<QueueService>();
    mockQueue.upsertScheduler.mockResolvedValue(undefined);
    mockQueue.listSchedulers.mockResolvedValue([]);
    mockQueue.removeScheduler.mockResolvedValue(undefined);
    const mockRegion = createMock<RegionDomainService>();
    mockRegion.getPluginDataSourceConfigs.mockResolvedValue([state]);

    const module = await Test.createTestingModule({
      providers: [
        RegionSyncScheduler,
        { provide: QueueService, useValue: mockQueue },
        { provide: PipelineJobService, useValue: createMock() },
        { provide: RegionDomainService, useValue: mockRegion },
      ],
    }).compile();
    scheduler = module.get(RegionSyncScheduler);
    queue = module.get(QueueService);
    region = module.get(RegionDomainService);

    await scheduler.reconcileSchedulers();
    queue.upsertScheduler.mockClear();
    queue.listSchedulers.mockResolvedValue(
      held('california-meetings-cron', 'boundaries-redraw-cron'),
    );
  });

  afterEach(() => {
    scheduler.onModuleDestroy();
    jest.useRealTimers();
  });

  it('writes nothing when the plugins and Redis are unchanged', async () => {
    await scheduler.reconcileSchedulers();

    expect(queue.upsertScheduler).not.toHaveBeenCalled();
    expect(queue.removeScheduler).not.toHaveBeenCalled();
  });

  it('schedules a county enabled since the last reconcile', async () => {
    region.getPluginDataSourceConfigs.mockResolvedValue([state, county]);

    await scheduler.reconcileSchedulers();

    expect(upserted()).toContain('california-sonoma-meetings-cron');
    expect(queue.removeScheduler).not.toHaveBeenCalled();
  });

  it('removes the schedulers of a county disabled since', async () => {
    queue.listSchedulers.mockResolvedValue(
      held(
        'california-meetings-cron',
        'california-sonoma-meetings-cron',
        'boundaries-redraw-cron',
      ),
    );

    await scheduler.reconcileSchedulers();

    expect(queue.removeScheduler).toHaveBeenCalledWith(
      'region-sync',
      'california-sonoma-meetings-cron',
    );
    expect(queue.removeScheduler).toHaveBeenCalledTimes(1);
  });

  it('puts back schedulers Redis has lost', async () => {
    queue.listSchedulers.mockResolvedValue([]);

    await scheduler.reconcileSchedulers();

    expect(upserted()).toEqual([
      'california-meetings-cron',
      'boundaries-redraw-cron',
    ]);
  });

  it('retries a failed upsert on the next reconcile, though Redis looks current', async () => {
    region.getPluginDataSourceConfigs.mockResolvedValue([state, county]);
    queue.upsertScheduler.mockRejectedValueOnce(new Error('Redis blip'));
    await scheduler.reconcileSchedulers();
    queue.upsertScheduler.mockClear();
    queue.listSchedulers.mockResolvedValue(
      held(
        'california-meetings-cron',
        'california-sonoma-meetings-cron',
        'boundaries-redraw-cron',
      ),
    );

    await scheduler.reconcileSchedulers();

    expect(upserted()).toContain('california-meetings-cron');
  });

  it('changes nothing, and does not throw, when the plugins cannot be read', async () => {
    region.getPluginDataSourceConfigs.mockRejectedValue(new Error('db down'));

    await expect(scheduler.reconcileSchedulers()).resolves.toBeUndefined();

    expect(queue.upsertScheduler).not.toHaveBeenCalled();
    expect(queue.removeScheduler).not.toHaveBeenCalled();
  });

  // California declares ten bills sources: they share one scheduler, which
  // Redis holds once. Counting them separately meant Redis never matched
  // and every reconcile rewrote everything.
  it('writes nothing on the next reconcile when sources share a scheduler', async () => {
    const weekly = { ...meetings, syncCadence: '0 3 * * 6' };
    region.getPluginDataSourceConfigs.mockResolvedValue([
      { regionId: 'california', sources: [meetings, weekly, meetings] },
    ]);
    await scheduler.reconcileSchedulers();
    queue.upsertScheduler.mockClear();

    await scheduler.reconcileSchedulers();

    expect(queue.upsertScheduler).not.toHaveBeenCalled();
  });

  it('gives a shared scheduler the last declared cadence, and says so', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const weekly = { ...meetings, syncCadence: '0 3 * * 6' };
    region.getPluginDataSourceConfigs.mockResolvedValue([
      { regionId: 'california', sources: [meetings, weekly] },
    ]);

    await scheduler.reconcileSchedulers();

    const call = queue.upsertScheduler.mock.calls.find(
      (c) => c[1] === 'california-meetings-cron',
    );
    expect(call?.[2]).toBe(
      staggeredCron('0 3 * * 6', 'california-meetings', 4),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('share scheduler california-meetings-cron'),
    );
    warn.mockRestore();
  });

  it('writes nothing when the same plugins come back in another order', async () => {
    region.getPluginDataSourceConfigs.mockResolvedValue([state, county]);
    await scheduler.reconcileSchedulers();
    queue.upsertScheduler.mockClear();
    queue.listSchedulers.mockResolvedValue(
      held(
        'california-meetings-cron',
        'california-sonoma-meetings-cron',
        'boundaries-redraw-cron',
      ),
    );
    region.getPluginDataSourceConfigs.mockResolvedValue([county, state]);

    await scheduler.reconcileSchedulers();

    expect(queue.upsertScheduler).not.toHaveBeenCalled();
  });

  it('writes a change to job data alone', async () => {
    const bills = {
      ...meetings,
      dataType: 'bills' as never,
      statusScanCadence: undefined as string | undefined,
    };
    region.getPluginDataSourceConfigs.mockResolvedValue([
      { regionId: 'california', sources: [bills] },
    ]);
    await scheduler.reconcileSchedulers();
    queue.upsertScheduler.mockClear();
    region.getPluginDataSourceConfigs.mockResolvedValue([
      {
        regionId: 'california',
        sources: [{ ...bills, statusScanCadence: '0 4 * * 0' }],
      },
    ]);

    await scheduler.reconcileSchedulers();

    expect(upserted()).toContain('california-bills-status-scan-cron');
  });

  it('runs one reconcile at a time', async () => {
    let release!: (v: never[]) => void;
    queue.listSchedulers.mockReturnValueOnce(
      new Promise((resolve) => (release = resolve)),
    );
    region.getPluginDataSourceConfigs.mockClear();

    const first = scheduler.reconcileSchedulers();
    await scheduler.reconcileSchedulers();
    release([]);
    await first;

    expect(region.getPluginDataSourceConfigs).toHaveBeenCalledTimes(1);
  });

  it('retries on the next reconcile when removing a stale scheduler fails', async () => {
    queue.listSchedulers.mockResolvedValue([
      ...held('california-meetings-cron', 'boundaries-redraw-cron'),
      { id: 'california-old-cron', pattern: '0 3 * * *', next: null },
    ]);
    queue.removeScheduler.mockRejectedValueOnce(new Error('Redis blip'));

    await scheduler.reconcileSchedulers();
    await scheduler.reconcileSchedulers();

    expect(queue.removeScheduler).toHaveBeenCalledTimes(2);
  });

  it('reconciles on an interval from boot, and stops on shutdown', async () => {
    jest.useFakeTimers();
    await scheduler.onApplicationBootstrap();
    region.getPluginDataSourceConfigs.mockClear();
    region.getPluginDataSourceConfigs.mockResolvedValue([state, county]);

    await jest.advanceTimersByTimeAsync(SCHEDULER_RECONCILE_MS);
    expect(region.getPluginDataSourceConfigs).toHaveBeenCalledTimes(1);
    expect(upserted()).toContain('california-sonoma-meetings-cron');

    scheduler.onModuleDestroy();
    await jest.advanceTimersByTimeAsync(SCHEDULER_RECONCILE_MS);
    expect(region.getPluginDataSourceConfigs).toHaveBeenCalledTimes(1);
  });
});

describe('staggeredCron', () => {
  const hourOf = (cron: string) => Number(cron.split(' ')[1]);

  it('moves the hour within the window, never before the declared one (#1640)', () => {
    const hours = new Set(
      Array.from({ length: 58 }, (_, i) =>
        hourOf(staggeredCron('0 2 * * *', `county-${i}-meetings`, 4)),
      ),
    );
    expect([...hours].every((h) => h >= 2 && h <= 5)).toBe(true);
    // 58 counties do not all land in one hour.
    expect(hours.size).toBeGreaterThan(1);
  });

  it('stops the window at midnight, so a day-pinned cadence keeps its day', () => {
    for (let i = 0; i < 50; i++) {
      const cron = staggeredCron('0 22 15 * *', `seed-${i}`, 6);
      expect(hourOf(cron)).toBeGreaterThanOrEqual(22);
      expect(hourOf(cron)).toBeLessThanOrEqual(23);
      expect(cron.split(' ').slice(2)).toEqual(['15', '*', '*']);
    }
  });

  it('leaves an hour that is not a single number alone', () => {
    expect(staggeredCron('0 */6 * * *', 'seed', 4).split(' ')[1]).toBe('*/6');
    expect(staggeredCron('0 1,13 * * *', 'seed', 4).split(' ')[1]).toBe('1,13');
  });

  it('moves only the minute with a one-hour window, the default', () => {
    expect(hourOf(staggeredCron('0 2 * * *', 'seed'))).toBe(2);
    expect(hourOf(staggeredCron('0 2 * * *', 'seed', 1))).toBe(2);
  });

  it('replaces the minute field with a deterministic offset', () => {
    const result = staggeredCron('0 2 * * *', 'california-meetings');
    const parts = result.split(' ');
    expect(parts).toHaveLength(5);
    expect(parts[1]).toBe('2');
    expect(Number(parts[0])).toBeGreaterThanOrEqual(0);
    expect(Number(parts[0])).toBeLessThan(60);
  });

  it('produces the same result for the same seed', () => {
    expect(staggeredCron('0 2 * * *', 'test-seed')).toBe(
      staggeredCron('0 2 * * *', 'test-seed'),
    );
  });

  it('produces different results for different seeds', () => {
    expect(staggeredCron('0 2 * * *', 'region-a-meetings')).not.toBe(
      staggeredCron('0 2 * * *', 'region-b-meetings'),
    );
  });

  it('preserves all non-minute fields of the base cron', () => {
    const result = staggeredCron('0 3 1 6 5', 'seed');
    const parts = result.split(' ');
    expect(parts[1]).toBe('3');
    expect(parts[2]).toBe('1');
    expect(parts[3]).toBe('6');
    expect(parts[4]).toBe('5');
  });
});

describe('cronWindowHours', () => {
  it('defaults to four hours when unset', () => {
    expect(cronWindowHours(undefined)).toEqual({ hours: 4, valid: true });
    expect(cronWindowHours('')).toEqual({ hours: 4, valid: true });
  });

  it('takes a whole number of hours from 1 to 24', () => {
    expect(cronWindowHours('1')).toEqual({ hours: 1, valid: true });
    expect(cronWindowHours('24')).toEqual({ hours: 24, valid: true });
  });

  it.each(['0', '25', '2.5', 'four', '-3'])(
    'falls back to the default for %p, and says it was invalid',
    (raw) => {
      expect(cronWindowHours(raw)).toEqual({ hours: 4, valid: false });
    },
  );
});
