import { Logger } from '@nestjs/common';
import { DbService } from '@opuspopuli/relationaldb-provider';
import type { QualityFinding, RegionQualityFacts } from './checks';
import { QualityAggregatesService } from './quality-aggregates.service';
import {
  AREAS,
  QualityScorecardService,
  UNSCORED_ERROR,
  byArea,
  worstStatus,
} from './quality-scorecard.service';

/**
 * The scorecard (#1617, subtask 3). The facts it reads, and the recorded
 * meetings check, come from a real database in
 * `__tests__/integration/region/region-quality.integration.spec.ts`.
 */

const NOW = new Date('2026-12-21T12:00:00Z');

function finding(
  checkId: string,
  status: QualityFinding['status'],
  explainedBy: string | null = null,
): QualityFinding {
  return {
    checkId,
    area: checkId.split('.')[0] as QualityFinding['area'],
    status,
    measured: null,
    threshold: null,
    sampleIds: [],
    explainedBy,
  };
}

/** A state with nothing stored: no members, so its one FAIL is the seats. */
function emptyState(regionId: string): RegionQualityFacts {
  return {
    regionId,
    now: NOW,
    isCounty: false,
    readable: new Set(['representatives']),
    declarations: { gaps: new Set(), unavailable: new Set() },
    members: [],
    districts: null,
    meetings: {
      total: 0,
      lastPastAt: null,
      nextAt: null,
      recentTotal: 0,
      recentWithAgenda: 0,
      previousTotal: null,
    },
    measures: [],
    boundaryLayers: [],
    financeItems: 0,
  };
}

describe('worstStatus', () => {
  it.each([
    [[], 'PASS'],
    [[finding('a.x', 'PASS'), finding('a.y', 'WARN')], 'WARN'],
    [[finding('a.x', 'FAIL'), finding('a.y', 'WARN')], 'FAIL'],
  ])('%#', (findings, expected) => {
    expect(worstStatus(findings as QualityFinding[])).toBe(expected);
  });
});

describe('byArea', () => {
  it('lists every area, and marks only an unexplained FAIL', () => {
    const areas = byArea([
      finding('meetings.recent', 'FAIL', 'meetings:unavailable'),
      finding('propositions.text', 'FAIL'),
      finding('bios.real', 'WARN'),
    ]);

    expect(areas.map((a) => a.area)).toEqual(AREAS);
    expect(
      Object.fromEntries(
        areas.map((a) => [a.area, [a.status, a.unexplainedFail]]),
      ),
    ).toEqual({
      representatives: ['PASS', false],
      bios: ['WARN', false],
      meetings: ['FAIL', false],
      propositions: ['FAIL', true],
      boundaries: ['PASS', false],
      campaign_finance: ['PASS', false],
    });
  });
});

describe('QualityScorecardService.scorecards', () => {
  function setup(
    plugins: { name: string; displayName: string }[],
    countFinding: QualityFinding | null = null,
  ) {
    const db = { regionPlugin: { findMany: jest.fn(async () => plugins) } };
    const aggregates = {
      factsFor: jest.fn(async (regionId: string) => {
        if (regionId === 'broken') throw new Error('bad row');
        return regionId === 'gone' ? null : emptyState(regionId);
      }),
      lastMeetingsCheck: jest.fn(async () =>
        countFinding ? { meetingTotal: 3, countFinding } : null,
      ),
    };
    const service = new QualityScorecardService(
      aggregates as unknown as QualityAggregatesService,
      db as unknown as DbService,
    );
    return { service, db, aggregates };
  }

  it('reads every enabled region when none is named', async () => {
    const { service, db } = setup([{ name: 'state', displayName: 'State' }]);

    const [card] = await service.scorecards(undefined, NOW);

    expect(db.regionPlugin.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { enabled: true } }),
    );
    expect(card).toMatchObject({
      regionId: 'state',
      regionName: 'State',
      isCounty: false,
      checkedAt: NOW,
      passesGate: false,
    });
    expect(card.areas.find((a) => a.area === 'representatives')).toMatchObject({
      status: 'FAIL',
      unexplainedFail: true,
    });
  });

  it('reads the named region, enabled or not', async () => {
    const { service, db } = setup([{ name: 'state', displayName: 'State' }]);

    await service.scorecards('state', NOW);

    expect(db.regionPlugin.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { name: 'state' } }),
    );
  });

  it('shows the drop check the last meetings sync recorded', async () => {
    const drop = finding('meetings.count', 'FAIL');
    const { service } = setup([{ name: 'state', displayName: 'State' }], drop);

    const [card] = await service.scorecards('state', NOW);

    expect(card.areas.find((a) => a.area === 'meetings')?.findings).toEqual([
      drop,
    ]);
  });

  it('leaves out a region whose plugin is gone', async () => {
    const { service } = setup([{ name: 'gone', displayName: 'Gone' }]);

    expect(await service.scorecards(undefined, NOW)).toEqual([]);
  });

  it('lists a region it cannot score as failing, and still scores the rest', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const { service } = setup([
      { name: 'broken', displayName: 'Broken' },
      { name: 'state', displayName: 'State' },
    ]);

    const cards = await service.scorecards(undefined, NOW);

    expect(cards.map((c) => c.regionId)).toEqual(['broken', 'state']);
    expect(cards[0]).toEqual({
      regionId: 'broken',
      regionName: 'Broken',
      isCounty: false,
      checkedAt: NOW,
      passesGate: false,
      areas: [],
      error: UNSCORED_ERROR,
    });
    expect(cards[1].error).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      { regionId: 'broken', err: 'bad row' },
      expect.any(String),
    );
    warn.mockRestore();
  });
});
