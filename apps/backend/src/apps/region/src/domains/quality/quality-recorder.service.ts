import { Injectable, Logger } from '@nestjs/common';
import { InjectMetric } from '@willsoto/nestjs-prometheus';
import { DbService } from '@opuspopuli/relationaldb-provider';
import { DataType, type SyncResult } from '@opuspopuli/common';
import { Gauge } from 'prom-client';
import {
  QUALITY_CHECKS,
  isUnexplainedFail,
  runQualityChecks,
  type QualityArea,
  type QualityFinding,
  type QualityStatus,
} from './checks';
import { QualityAggregatesService } from './quality-aggregates.service';

/**
 * Runs the quality checks after each sync (#1617, subtask 2) and records
 * what they found where an operator already looks: on the job's result,
 * as a gauge, and in one log line per region with record ids only (D5).
 *
 * Never blocks or fails a sync. A check that cannot run is logged and the
 * results go through unannotated.
 */

/** The quality areas a sync of each data type can change. */
const AREAS_BY_TYPE: Readonly<Record<string, readonly QualityArea[]>> = {
  [DataType.REPRESENTATIVES]: ['representatives', 'bios'],
  [DataType.MEETINGS]: ['meetings'],
  [DataType.PROPOSITIONS]: ['propositions'],
  [DataType.CAMPAIGN_FINANCE]: ['campaign_finance'],
  [DataType.BOUNDARIES]: ['boundaries'],
};

/**
 * Every status and explanation a gauge series can carry. All are written
 * on each check, zeros included: a gauge keeps the last value of a label
 * set for ever, so a FAIL that cleared would otherwise read as current.
 */
const SERIES: readonly { status: QualityStatus; explained: boolean }[] = [
  { status: 'PASS', explained: false },
  { status: 'WARN', explained: false },
  { status: 'WARN', explained: true },
  { status: 'FAIL', explained: false },
  { status: 'FAIL', explained: true },
];

/**
 * A finding as a job records it. A boundaries result covers every region,
 * so its findings name theirs; any other result's region is its own.
 */
export type RecordedFinding = QualityFinding & { regionId?: string };

/** A sync result with what the checks found for its region and type. */
export type CheckedSyncResult = SyncResult & {
  qualityFindings?: RecordedFinding[];
  /** Meetings: the region's total after this sync, for the next drop check. */
  meetingTotal?: number;
};

export function areasFor(dataType: string): readonly QualityArea[] {
  return AREAS_BY_TYPE[dataType] ?? [];
}

@Injectable()
export class QualityRecorderService {
  private readonly logger = new Logger(QualityRecorderService.name);

  constructor(
    private readonly aggregates: QualityAggregatesService,
    private readonly db: DbService,
    @InjectMetric('region_quality_findings')
    private readonly gauge: Gauge<string>,
  ) {}

  /**
   * Each result with its region's findings for the areas its type covers.
   * A boundaries load draws every enabled region's map, so its one result
   * carries every region's boundary findings.
   */
  async annotate(
    results: readonly SyncResult[],
    pipelineJobId: string,
  ): Promise<CheckedSyncResult[]> {
    const annotated: CheckedSyncResult[] = [];
    for (const result of results) {
      annotated.push(await this.annotateOne(result, pipelineJobId));
    }
    return annotated;
  }

  private async annotateOne(
    result: SyncResult,
    pipelineJobId: string,
  ): Promise<CheckedSyncResult> {
    const areas = areasFor(result.dataType);
    if (areas.length === 0) return result;
    try {
      const regions =
        result.dataType === DataType.BOUNDARIES
          ? await this.enabledRegions()
          : [result.regionId];
      const findings: RecordedFinding[] = [];
      let meetingTotal: number | undefined;
      for (const regionId of regions) {
        const checked = await this.check(
          regionId,
          result,
          areas,
          pipelineJobId,
        );
        findings.push(...(checked?.findings ?? []));
        meetingTotal = checked?.meetingTotal;
      }
      return {
        ...result,
        qualityFindings: findings,
        ...(result.dataType === DataType.MEETINGS &&
          meetingTotal !== undefined && { meetingTotal }),
      };
    } catch (error) {
      this.logger.warn(
        {
          regionId: result.regionId,
          dataType: result.dataType,
          err: (error as Error).message,
        },
        'Quality checks could not run; the sync result is kept as it is',
      );
      return result;
    }
  }

  /** One region's findings in the given areas; null for a region with no plugin. */
  private async check(
    regionId: string,
    result: SyncResult,
    areas: readonly QualityArea[],
    pipelineJobId: string,
  ): Promise<{ findings: RecordedFinding[]; meetingTotal: number } | null> {
    const previousMeetingTotal =
      result.dataType === DataType.MEETINGS
        ? await this.previousMeetingTotal(regionId, pipelineJobId)
        : null;
    const facts = await this.aggregates.factsFor(regionId, {
      previousMeetingTotal,
    });
    if (!facts) return null;
    const findings = runQualityChecks(facts).filter((f) =>
      areas.includes(f.area),
    );
    this.publish(regionId, areas, findings);
    this.log(regionId, result.dataType, findings);
    return {
      findings:
        result.dataType === DataType.BOUNDARIES
          ? findings.map((f) => ({ ...f, regionId }))
          : findings,
      meetingTotal: facts.meetings.total,
    };
  }

  /**
   * The meeting total the region's last checked meetings sync left. Read
   * from its job's result, so the drop check needs no table of its own.
   */
  private async previousMeetingTotal(
    regionId: string,
    pipelineJobId: string,
  ): Promise<number | null> {
    const [row] =
      (await this.db.$queryRaw<{ total: number }[]>`
        SELECT (r->>'meetingTotal')::int AS total
          FROM pipeline_jobs j,
               jsonb_array_elements(
                 CASE WHEN jsonb_typeof(j.result) = 'array'
                      THEN j.result ELSE '[]'::jsonb END) r
         WHERE j.id <> ${pipelineJobId}
           AND ${DataType.MEETINGS} = ANY(j.data_types)
           AND j.finished_at IS NOT NULL
           AND r->>'regionId' = ${regionId}
           AND r->>'dataType' = ${DataType.MEETINGS}
           AND jsonb_typeof(r->'meetingTotal') = 'number'
         ORDER BY j.finished_at DESC
         LIMIT 1
      `) ?? [];
    return row?.total ?? null;
  }

  private async enabledRegions(): Promise<string[]> {
    const rows = await this.db.regionPlugin.findMany({
      where: { enabled: true },
      select: { name: true },
      orderBy: { name: 'asc' },
    });
    return rows.map((r) => r.name);
  }

  /** Every check in the areas, every series, zeros included. */
  private publish(
    regionId: string,
    areas: readonly QualityArea[],
    findings: readonly QualityFinding[],
  ): void {
    for (const check of QUALITY_CHECKS.filter((c) => areas.includes(c.area))) {
      for (const { status, explained } of SERIES) {
        const count = findings.filter(
          (f) =>
            f.checkId === check.id &&
            f.status === status &&
            (f.explainedBy !== null) === explained,
        ).length;
        this.gauge.set(
          {
            region: regionId,
            check: check.id,
            status,
            explained: String(explained),
          },
          count,
        );
      }
    }
  }

  /** One line per region: counts, and the record ids behind each unexplained FAIL. */
  private log(
    regionId: string,
    dataType: string,
    findings: readonly QualityFinding[],
  ): void {
    const count = (status: QualityStatus) =>
      findings.filter((f) => f.status === status).length;
    const unexplained = findings.filter(isUnexplainedFail);
    const fields = {
      regionId,
      dataType,
      pass: count('PASS'),
      warn: count('WARN'),
      fail: count('FAIL'),
      unexplainedFails: unexplained.map((f) => ({
        checkId: f.checkId,
        sampleIds: f.sampleIds,
      })),
    };
    if (unexplained.length > 0) {
      this.logger.warn(fields, 'Region data is below the quality bar');
    } else {
      this.logger.log(fields, 'Region data checked against the quality bar');
    }
  }
}
