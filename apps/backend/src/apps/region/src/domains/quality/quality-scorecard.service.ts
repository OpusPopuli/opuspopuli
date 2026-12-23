import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '@opuspopuli/relationaldb-provider';
import {
  isUnexplainedFail,
  runQualityChecks,
  type QualityArea,
  type QualityFinding,
  type QualityStatus,
} from './checks';
import { QualityAggregatesService } from './quality-aggregates.service';

/**
 * The scorecard (#1617, D6): each region's data against the quality bar,
 * area by area, from the same check registry the syncs run (D1).
 *
 * The one check a scorecard cannot run itself is the meeting drop, which
 * compares a sync with the one before it. It shows the finding the
 * region's last meetings sync recorded, so the two never disagree.
 */

/** The areas, in the order a scorecard lists them. */
export const AREAS: readonly QualityArea[] = [
  'representatives',
  'bios',
  'meetings',
  'propositions',
  'boundaries',
  'campaign_finance',
];

const SEVERITY: Record<QualityStatus, number> = { PASS: 0, WARN: 1, FAIL: 2 };

export interface ScorecardArea {
  area: QualityArea;
  status: QualityStatus;
  unexplainedFail: boolean;
  findings: QualityFinding[];
}

export interface Scorecard {
  regionId: string;
  regionName: string;
  isCounty: boolean;
  checkedAt: Date;
  passesGate: boolean;
  areas: ScorecardArea[];
  /** Set when the region could not be scored; it then never passes. */
  error?: string;
}

/** What an operator sees for a region that could not be scored. */
export const UNSCORED_ERROR =
  'The scorecard could not be computed for this region; the region service log names the cause.';

/** The worst status among the findings; PASS when there are none. */
export function worstStatus(
  findings: readonly QualityFinding[],
): QualityStatus {
  return findings.reduce<QualityStatus>(
    (worst, f) => (SEVERITY[f.status] > SEVERITY[worst] ? f.status : worst),
    'PASS',
  );
}

/** Findings grouped by area, every area listed, checked or not. */
export function byArea(findings: readonly QualityFinding[]): ScorecardArea[] {
  return AREAS.map((area) => {
    const inArea = findings.filter((f) => f.area === area);
    return {
      area,
      status: worstStatus(inArea),
      unexplainedFail: inArea.some(isUnexplainedFail),
      findings: inArea,
    };
  });
}

@Injectable()
export class QualityScorecardService {
  private readonly logger = new Logger(QualityScorecardService.name);

  constructor(
    private readonly aggregates: QualityAggregatesService,
    private readonly db: DbService,
  ) {}

  /**
   * One region's scorecard, or every enabled region's when none is named.
   * A region with no plugin has none. A region that cannot be scored is
   * listed as failing the gate, so it neither passes unseen nor hides the
   * others.
   */
  async scorecards(regionId?: string, now = new Date()): Promise<Scorecard[]> {
    const plugins = await this.db.regionPlugin.findMany({
      where: regionId ? { name: regionId } : { enabled: true },
      select: { name: true, displayName: true },
      orderBy: { name: 'asc' },
    });
    const cards: Scorecard[] = [];
    for (const plugin of plugins) {
      const card = await this.scorecard(
        plugin.name,
        plugin.displayName,
        now,
      ).catch((error: unknown) =>
        this.unscored(plugin.name, plugin.displayName, now, error),
      );
      if (card) cards.push(card);
    }
    return cards;
  }

  private async scorecard(
    regionId: string,
    regionName: string,
    now: Date,
  ): Promise<Scorecard | null> {
    const [facts, meetings] = await Promise.all([
      this.aggregates.factsFor(regionId, { now }),
      this.aggregates.lastMeetingsCheck(regionId),
    ]);
    if (!facts) return null;
    const findings = [
      ...runQualityChecks(facts),
      ...(meetings?.countFinding ? [meetings.countFinding] : []),
    ];
    return {
      regionId,
      regionName,
      isCounty: facts.isCounty,
      checkedAt: now,
      passesGate: !findings.some(isUnexplainedFail),
      areas: byArea(findings),
    };
  }

  private unscored(
    regionId: string,
    regionName: string,
    now: Date,
    error: unknown,
  ): Scorecard {
    this.logger.warn(
      { regionId, err: (error as Error)?.message },
      'Region scorecard could not be computed',
    );
    return {
      regionId,
      regionName,
      isCounty: false,
      checkedAt: now,
      passesGate: false,
      areas: [],
      error: UNSCORED_ERROR,
    };
  }
}
