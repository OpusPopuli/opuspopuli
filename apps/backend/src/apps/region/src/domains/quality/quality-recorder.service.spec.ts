import { Logger } from '@nestjs/common';
import { DataType, type SyncResult } from '@opuspopuli/common';
import { DbService } from '@opuspopuli/relationaldb-provider';
import type { Gauge } from 'prom-client';
import { QUALITY_CHECKS, type RegionQualityFacts } from './checks';
import { QualityAggregatesService } from './quality-aggregates.service';
import { QualityRecorderService, areasFor } from './quality-recorder.service';

/**
 * Recording the quality checks after a sync (#1617, subtask 2). The
 * last-meetings-check query runs against a real database in
 * `__tests__/integration/region/region-quality.integration.spec.ts`.
 */

const NOW = new Date('2026-12-20T12:00:00Z');
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000);

/**
 * One seat, filled by a member with no photo (a WARN), and one measure
 * whose text is a title (a FAIL); everything else passes.
 */
function county(regionId: string): RegionQualityFacts {
  return {
    regionId,
    now: NOW,
    isCounty: true,
    readable: new Set(['representatives', 'meetings', 'propositions']),
    declarations: { gaps: new Set(), unavailable: new Set() },
    members: [
      {
        id: `${regionId}-rep-1`,
        district: '1',
        hasPhoto: false,
        hasContact: true,
        bio: null,
        bioSource: null,
      },
    ],
    districts: [{ id: 'district-1', district: '1', hasShape: true }],
    meetings: {
      total: 40,
      lastPastAt: day(-3),
      nextAt: day(7),
      recentTotal: 10,
      recentWithAgenda: 10,
      previousTotal: null,
    },
    measures: [
      {
        id: `${regionId}-measure-a`,
        textLength: 9,
        hasElectionDate: true,
        analysed: true,
        analysisFailed: false,
      },
    ],
    boundaryLayers: [{ layer: 'COUNTY_SUPERVISOR_DISTRICT:x-', withShape: 1 }],
    financeItems: 3,
  };
}

function syncResult(dataType: DataType, regionId = 'county-a'): SyncResult {
  return {
    regionId,
    dataType,
    itemsProcessed: 1,
    itemsCreated: 0,
    itemsUpdated: 1,
    itemsSkipped: 0,
    errors: [],
    syncedAt: NOW,
  };
}

function setup(
  options: {
    previousTotal?: number;
    enabled?: string[];
    facts?: (regionId: string) => RegionQualityFacts | null;
  } = {},
) {
  const aggregates = {
    factsFor: jest.fn(async (regionId: string) =>
      (options.facts ?? county)(regionId),
    ),
    lastMeetingsCheck: jest.fn(async () =>
      options.previousTotal === undefined
        ? null
        : { meetingTotal: options.previousTotal, countFinding: null },
    ),
  };
  const db = {
    regionPlugin: {
      findMany: jest.fn(async () =>
        (options.enabled ?? []).map((name) => ({ name })),
      ),
    },
  };
  const gauge = { set: jest.fn() };
  const recorder = new QualityRecorderService(
    aggregates as unknown as QualityAggregatesService,
    db as unknown as DbService,
    gauge as unknown as Gauge<string>,
  );
  return { recorder, aggregates, db, gauge };
}

describe('areasFor', () => {
  it('maps each checked type to the areas its sync changes', () => {
    expect(areasFor(DataType.REPRESENTATIVES)).toEqual([
      'representatives',
      'bios',
    ]);
    expect(areasFor(DataType.BILLS)).toEqual([]);
  });
});

describe('QualityRecorderService.annotate', () => {
  let warn: jest.SpyInstance;
  let log: jest.SpyInstance;

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
  });

  afterEach(() => jest.restoreAllMocks());

  it('records only the findings in the synced type’s areas', async () => {
    const { recorder } = setup();

    const [checked] = await recorder.annotate(
      [syncResult(DataType.REPRESENTATIVES)],
      'job-1',
    );

    const areas = new Set(checked.qualityFindings!.map((f) => f.area));
    expect([...areas].sort()).toEqual(['bios', 'representatives']);
    expect(
      checked.qualityFindings!.find(
        (f) => f.checkId === 'representatives.photos',
      ),
    ).toMatchObject({ status: 'WARN', sampleIds: ['county-a-rep-1'] });
    expect(checked).not.toHaveProperty('meetingTotal');
  });

  it('writes every series of every check in the areas, zeros included', async () => {
    const { recorder, gauge } = setup();

    await recorder.annotate([syncResult(DataType.REPRESENTATIVES)], 'job-1');

    const checks = QUALITY_CHECKS.filter((c) =>
      ['representatives', 'bios'].includes(c.area),
    );
    expect(gauge.set).toHaveBeenCalledTimes(checks.length * 5);
    expect(gauge.set).toHaveBeenCalledWith(
      {
        region: 'county-a',
        check: 'representatives.photos',
        status: 'WARN',
        explained: 'false',
      },
      1,
    );
    expect(gauge.set).toHaveBeenCalledWith(
      {
        region: 'county-a',
        check: 'representatives.photos',
        status: 'PASS',
        explained: 'false',
      },
      0,
    );
  });

  it('feeds the previous meeting total in and records the new one', async () => {
    const { recorder, aggregates } = setup({ previousTotal: 100 });

    const [checked] = await recorder.annotate(
      [syncResult(DataType.MEETINGS)],
      'job-2',
    );

    expect(aggregates.lastMeetingsCheck).toHaveBeenCalledWith(
      'county-a',
      'job-2',
    );
    expect(aggregates.factsFor).toHaveBeenCalledWith('county-a', {
      previousMeetingTotal: 100,
    });
    expect(checked.meetingTotal).toBe(40);
  });

  it('reads no previous total for a sync that is not of meetings', async () => {
    const { recorder, aggregates } = setup({ previousTotal: 100 });

    await recorder.annotate([syncResult(DataType.PROPOSITIONS)], 'job-3');

    expect(aggregates.lastMeetingsCheck).not.toHaveBeenCalled();
    expect(aggregates.factsFor).toHaveBeenCalledWith('county-a', {
      previousMeetingTotal: null,
    });
  });

  it('checks every enabled region’s map after a boundaries load, each finding naming its region', async () => {
    const { recorder, aggregates } = setup({
      enabled: ['county-a', 'county-b'],
    });

    const [checked] = await recorder.annotate(
      [syncResult(DataType.BOUNDARIES, 'california')],
      'job-4',
    );

    expect(aggregates.factsFor).toHaveBeenCalledTimes(2);
    expect(new Set(checked.qualityFindings!.map((f) => f.regionId))).toEqual(
      new Set(['county-a', 'county-b']),
    );
    expect(checked.qualityFindings!.every((f) => f.area === 'boundaries')).toBe(
      true,
    );
  });

  it('leaves a type the checks do not cover as it was', async () => {
    const { recorder, aggregates } = setup();
    const bills = syncResult(DataType.BILLS);

    const [checked] = await recorder.annotate([bills], 'job-5');

    expect(checked).toBe(bills);
    expect(aggregates.factsFor).not.toHaveBeenCalled();
  });

  it('records no findings for a region with no plugin', async () => {
    const { recorder, gauge } = setup({ facts: () => null });

    const [checked] = await recorder.annotate(
      [syncResult(DataType.PROPOSITIONS)],
      'job-6',
    );

    expect(checked.qualityFindings).toEqual([]);
    expect(gauge.set).not.toHaveBeenCalled();
  });

  it('keeps the result as it was when the checks cannot run', async () => {
    const { recorder, aggregates } = setup();
    aggregates.factsFor.mockRejectedValue(new Error('connection reset'));
    const measures = syncResult(DataType.PROPOSITIONS);

    const [checked] = await recorder.annotate([measures], 'job-7');

    expect(checked).toBe(measures);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: 'connection reset' }),
      expect.any(String),
    );
  });

  it('warns with the record ids behind an unexplained FAIL, and nothing else', async () => {
    const { recorder } = setup();

    await recorder.annotate([syncResult(DataType.PROPOSITIONS)], 'job-8');

    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        regionId: 'county-a',
        fail: 1,
        unexplainedFails: [
          { checkId: 'propositions.text', sampleIds: ['county-a-measure-a'] },
        ],
      }),
      'Region data is below the quality bar',
    );
    expect(log).not.toHaveBeenCalled();
  });

  it('logs at info when nothing fails unexplained', async () => {
    const { recorder } = setup();

    await recorder.annotate([syncResult(DataType.MEETINGS)], 'job-9');

    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ fail: 0, unexplainedFails: [] }),
      'Region data checked against the quality bar',
    );
    expect(warn).not.toHaveBeenCalled();
  });
});
