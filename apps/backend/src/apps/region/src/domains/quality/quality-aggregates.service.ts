import { Injectable } from '@nestjs/common';
import { compileBioPatterns } from '../bio-pattern';
import type { ContactInfo, DeclarativeRegionConfig } from '@opuspopuli/common';
import { DbService } from '@opuspopuli/relationaldb-provider';
import { DataType } from '@opuspopuli/common';
import { inEffectSql } from 'src/common/geocoding/in-effect';
import {
  declarationsOf,
  type QualityFinding,
  type BoundaryLayerFacts,
  type DistrictFacts,
  type MeasureFacts,
  type MeetingFacts,
  type MemberFacts,
  type RegionQualityFacts,
} from './checks';
import { THRESHOLDS } from './thresholds';

/**
 * Gathers the facts the quality checks read (#1617), one query per area,
 * each scoped to one region on existing indexes. Reads only: a check never
 * blocks or changes a write (D5).
 */

/** The platform's type for a county's supervisorial districts. */
const SUPERVISOR_DISTRICT = 'COUNTY_SUPERVISOR_DISTRICT';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The check that compares a sync's meeting total with the one before. */
export const MEETINGS_COUNT_CHECK = 'meetings.count';

interface PluginRow {
  name: string;
  parentRegionId: string | null;
  config: unknown;
}

/** What the region's last checked meetings sync recorded (#1617). */
export interface MeetingsCheck {
  /** The region's meeting total after that sync. */
  meetingTotal: number;
  /** Its drop check, where it had a total before it to compare with. */
  countFinding: QualityFinding | null;
}

interface Layer {
  type: string;
  prefix: string;
}

function asConfig(config: unknown): DeclarativeRegionConfig | null {
  return (config as DeclarativeRegionConfig | null) ?? null;
}

/** Every configured boundary layer, by its type and fips prefix. */
export function boundaryLayersOf(config: unknown): Layer[] {
  const sources = asConfig(config)?.boundarySources;
  return [
    ...(sources?.tigerLayers ?? []),
    ...(sources?.geoportalLayers ?? []),
  ].map((l) => ({
    type: l.jurisdictionType as string,
    prefix: l.fipsPrefix ?? '',
  }));
}

/** Data types with at least one source the syncs may read. */
export function readableTypesOf(config: unknown): Set<string> {
  const sources = asConfig(config)?.dataSources ?? [];
  return new Set(
    sources.filter((s) => !s.unavailable).map((s) => s.dataType as string),
  );
}

/** Any way to reach the member: an email, a website or an office phone. */
export function hasContact(contactInfo: unknown): boolean {
  const info = (contactInfo ?? {}) as ContactInfo;
  const filled = (v: unknown) => typeof v === 'string' && v.trim() !== '';
  return (
    filled(info.email) ||
    filled(info.website) ||
    (Array.isArray(info.offices) ? info.offices : []).some((o) =>
      filled(o?.phone),
    )
  );
}

/**
 * The bio noise patterns as the sync applies them: the state plugin's
 * (the root region's). Where it has none, the defaults apply, so the check
 * is never looser than a write.
 */
export function noisePatternsOf(config: unknown): RegExp[] | undefined {
  const patterns = compileBioPatterns(asConfig(config)?.bioNoisePatterns);
  return patterns.length > 0 ? patterns : undefined;
}

@Injectable()
export class QualityAggregatesService {
  constructor(private readonly db: DbService) {}

  /**
   * A region's facts, or null for a region with no plugin. Pass the
   * meeting total the previous sync left, where known, for the drop check.
   */
  async factsFor(
    regionId: string,
    options: { now?: Date; previousMeetingTotal?: number | null } = {},
  ): Promise<RegionQualityFacts | null> {
    const plugin = await this.plugin(regionId);
    if (!plugin) return null;
    const root = plugin.parentRegionId
      ? await this.plugin(plugin.parentRegionId)
      : plugin;
    const now = options.now ?? new Date();
    const layers = boundaryLayersOf(plugin.config);
    const supervisors = layers.find((l) => l.type === SUPERVISOR_DISTRICT);
    const [members, districts, meetings, measures, boundaryLayers, finance] =
      await Promise.all([
        this.members(regionId),
        supervisors ? this.districts(supervisors.prefix, now) : null,
        this.meetings(regionId, now),
        this.measures(regionId),
        this.boundaryLayers(layers),
        this.financeItems(regionId),
      ]);
    return {
      regionId,
      now,
      isCounty: plugin.parentRegionId !== null,
      readable: readableTypesOf(plugin.config),
      declarations: declarationsOf(plugin.config),
      members,
      districts,
      meetings: {
        ...meetings,
        previousTotal: options.previousMeetingTotal ?? null,
      },
      measures,
      boundaryLayers,
      financeItems: finance,
      bioNoisePatterns: noisePatternsOf(root?.config),
    };
  }

  /**
   * The region's last checked meetings sync, read from its job's result,
   * so the drop check needs no table of its own. Skips the given job: a
   * sync being checked is not its own previous one. Only the region's own
   * jobs and all-region ones are read, on the region_id index, so the
   * lookup does not grow with every other region's history.
   */
  async lastMeetingsCheck(
    regionId: string,
    excludeJobId?: string,
  ): Promise<MeetingsCheck | null> {
    const [row] =
      (await this.db.$queryRaw<
        { total: number; findings: QualityFinding[] | null }[]
      >`
        SELECT (r->>'meetingTotal')::int AS total,
               r->'qualityFindings' AS findings
          FROM pipeline_jobs j,
               jsonb_array_elements(
                 CASE WHEN jsonb_typeof(j.result) = 'array'
                      THEN j.result ELSE '[]'::jsonb END) r
         WHERE j.id <> ${excludeJobId ?? ''}
           AND (j.region_id = ${regionId} OR j.region_id IS NULL)
           AND ${DataType.MEETINGS} = ANY(j.data_types)
           AND j.finished_at IS NOT NULL
           AND r->>'regionId' = ${regionId}
           AND r->>'dataType' = ${DataType.MEETINGS}
           AND jsonb_typeof(r->'meetingTotal') = 'number'
         ORDER BY j.finished_at DESC
         LIMIT 1
      `) ?? [];
    if (!row) return null;
    const findings = Array.isArray(row.findings) ? row.findings : [];
    return {
      meetingTotal: row.total,
      countFinding:
        findings.find((f) => f?.checkId === MEETINGS_COUNT_CHECK) ?? null,
    };
  }

  private plugin(name: string): Promise<PluginRow | null> {
    return this.db.regionPlugin.findUnique({
      where: { name },
      select: { name: true, parentRegionId: true, config: true },
    });
  }

  private async members(regionId: string): Promise<MemberFacts[]> {
    const rows = await this.db.representative.findMany({
      where: { regionId, deletedAt: null },
      select: {
        id: true,
        district: true,
        photoUrl: true,
        contactInfo: true,
        bio: true,
        bioSource: true,
      },
      orderBy: { district: 'asc' },
    });
    return rows.map((r) => ({
      id: r.id,
      district: r.district,
      hasPhoto: Boolean(r.photoUrl?.trim()),
      hasContact: hasContact(r.contactInfo),
      bio: r.bio,
      bioSource: r.bioSource,
    }));
  }

  /** The county's in-effect supervisorial districts under its layer's prefix. */
  private async districts(prefix: string, now: Date): Promise<DistrictFacts[]> {
    const rows = await this.db.$queryRaw<
      {
        id: string;
        fips_code: string | null;
        name: string;
        has_shape: boolean;
      }[]
    >`
      SELECT j.id, j.fips_code, j.name, j.boundary IS NOT NULL AS has_shape
        FROM jurisdictions j
       WHERE j.type::text = ${SUPERVISOR_DISTRICT}
         AND starts_with(coalesce(j.fips_code, ''), ${prefix})
         AND ${inEffectSql('j', now)}
       ORDER BY j.fips_code
    `;
    return (rows ?? []).map((r) => ({
      id: r.id,
      district:
        prefix && r.fips_code ? r.fips_code.slice(prefix.length) : r.name,
      hasShape: r.has_shape,
    }));
  }

  private async meetings(
    regionId: string,
    now: Date,
  ): Promise<Omit<MeetingFacts, 'previousTotal'>> {
    const windowStart = new Date(
      now.getTime() - THRESHOLDS.agendaWindowDays.value * DAY_MS,
    );
    const [row] =
      (await this.db.$queryRaw<
        {
          total: number;
          last_past: Date | null;
          next_at: Date | null;
          recent_total: number;
          recent_with_agenda: number;
        }[]
      >`
        SELECT count(*)::int AS total,
               max(scheduled_at) FILTER (WHERE scheduled_at <= ${now}) AS last_past,
               min(scheduled_at) FILTER (WHERE scheduled_at > ${now}) AS next_at,
               count(*) FILTER (WHERE scheduled_at > ${windowStart}
                                  AND scheduled_at <= ${now})::int AS recent_total,
               count(*) FILTER (WHERE scheduled_at > ${windowStart}
                                  AND scheduled_at <= ${now}
                                  AND agenda_url IS NOT NULL)::int AS recent_with_agenda
          FROM meetings
         WHERE region_id = ${regionId} AND deleted_at IS NULL
      `) ?? [];
    return {
      total: row?.total ?? 0,
      lastPastAt: row?.last_past ?? null,
      nextAt: row?.next_at ?? null,
      recentTotal: row?.recent_total ?? 0,
      recentWithAgenda: row?.recent_with_agenda ?? 0,
    };
  }

  private async measures(regionId: string): Promise<MeasureFacts[]> {
    const rows = await this.db.$queryRaw<
      {
        id: string;
        text_length: number;
        has_election_date: boolean;
        analysed: boolean;
        analysis_failed: boolean;
      }[]
    >`
      SELECT id,
             coalesce(length(full_text), 0)::int AS text_length,
             election_date IS NOT NULL AS has_election_date,
             analysis_summary IS NOT NULL AS analysed,
             analysis_failure_reason IS NOT NULL AS analysis_failed
        FROM propositions
       WHERE region_plugin_name = ${regionId} AND deleted_at IS NULL
       ORDER BY external_id
    `;
    return (rows ?? []).map((r) => ({
      id: r.id,
      textLength: r.text_length,
      hasElectionDate: r.has_election_date,
      analysed: r.analysed,
      analysisFailed: r.analysis_failed,
    }));
  }

  /** How many rows each configured layer loaded with a shape. */
  private async boundaryLayers(layers: Layer[]): Promise<BoundaryLayerFacts[]> {
    if (layers.length === 0) return [];
    const rows = await this.db.$queryRaw<
      { type: string; prefix: string; with_shape: number }[]
    >`
      SELECT l.type, l.prefix,
             count(j.id) FILTER (WHERE j.boundary IS NOT NULL)::int AS with_shape
        FROM unnest(${layers.map((l) => l.type)}::text[],
                    ${layers.map((l) => l.prefix)}::text[]) AS l(type, prefix)
        LEFT JOIN jurisdictions j
               ON j.type::text = l.type
              AND starts_with(coalesce(j.fips_code, ''), l.prefix)
       GROUP BY l.type, l.prefix
       ORDER BY l.type, l.prefix
    `;
    return (rows ?? []).map((r) => ({
      layer: r.prefix ? `${r.type}:${r.prefix}` : r.type,
      withShape: r.with_shape,
    }));
  }

  /**
   * Items the latest successful read of each campaign finance source
   * returned, together. Per source: the state reads many bulk files, and
   * its latest read alone may be one that legitimately added nothing.
   */
  private async financeItems(regionId: string): Promise<number> {
    const [row] =
      (await this.db.$queryRaw<{ items: number }[]>`
        SELECT coalesce(sum(items), 0)::int AS items
          FROM (SELECT DISTINCT ON (source_url) items_extracted AS items
                  FROM pipeline_executions
                 WHERE region_id = ${regionId}
                   AND data_type = 'campaign_finance'
                   AND success AND status = 'completed'
                 ORDER BY source_url, executed_at DESC) latest
      `) ?? [];
    return row?.items ?? 0;
  }
}
