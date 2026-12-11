import { Injectable } from '@nestjs/common';
import { DbService } from '@opuspopuli/relationaldb-provider';
import type {
  CountyStatisticLayerModel,
  CountyStatisticModel,
} from './models/county-statistic.model';

interface StatisticRow {
  metric: string;
  value: string;
  margin_of_error: string | null;
  unit: string;
  vintage: string;
  as_of: Date;
  state_value: string | null;
  source_name: string;
  source_url: string;
  retrieved_at: Date;
}

interface LayerRow {
  fips: string;
  value: string;
  margin_of_error: string | null;
  unit: string;
  vintage: string;
  as_of: Date;
  source_id: string;
  source_name: string;
  source_url: string;
  retrieved_at: Date;
}

/** A county's FIPS code: two state digits, three county digits. */
const COUNTY_FIPS_LENGTH = 5;

const numberOrNull = (v: string | null): number | null =>
  v === null ? null : Number(v);

/**
 * Read side for county figures (#1485): each metric's latest vintage for a
 * county, with the state's value of the same metric and vintage.
 *
 * Public records only. This service must never join to user, signup or
 * activation data (epic #1105, criterion 9); a test holds it to that.
 */
@Injectable()
export class CountyStatisticsQueryService {
  constructor(private readonly db: DbService) {}

  async forCounty(fips: string): Promise<CountyStatisticModel[]> {
    const stateFips = fips.slice(0, 2);
    const rows = await this.db.$queryRaw<StatisticRow[]>`
      SELECT DISTINCT ON (c.metric)
             c.metric, c.value::text AS value,
             c.margin_of_error::text AS margin_of_error,
             c.unit, c.vintage, c.as_of,
             s.value::text AS state_value,
             c.source_name, c.source_url, c.retrieved_at
        FROM county_statistics c
        LEFT JOIN county_statistics s
          ON s.fips = ${stateFips} AND s.metric = c.metric AND s.vintage = c.vintage
       WHERE c.fips = ${fips}
       -- Two vintages on one day (rare) fall back to the later label, so the
       -- choice is stable rather than whichever row the plan reads first.
       ORDER BY c.metric, c.as_of DESC, c.vintage DESC
    `;
    return rows.map((r) => ({
      metric: r.metric,
      value: Number(r.value),
      marginOfError: numberOrNull(r.margin_of_error),
      unit: r.unit,
      vintage: r.vintage,
      asOf: r.as_of.toISOString().slice(0, 10),
      stateValue: numberOrNull(r.state_value),
      sourceName: r.source_name,
      sourceUrl: r.source_url,
      retrievedAt: r.retrieved_at,
    }));
  }

  /**
   * One figure for every county that has it (#1576), at the latest vintage
   * any county has, from that vintage's one source: what a statewide map
   * shades, under a single citation. Counties without that
   * vintage are left out rather than shown from another year. Null when no
   * county has the figure.
   */
  async layer(metric: string): Promise<CountyStatisticLayerModel | null> {
    const rows = await this.db.$queryRaw<LayerRow[]>`
      WITH latest AS (
        SELECT vintage, source_id
          FROM county_statistics
         WHERE metric = ${metric} AND length(fips) = ${COUNTY_FIPS_LENGTH}
         -- Two sources with one vintage label (rare) fall back to the first
         -- source by id, so the choice is stable.
         ORDER BY as_of DESC, vintage DESC, source_id
         LIMIT 1
      )
      SELECT c.fips, c.value::text AS value,
             c.margin_of_error::text AS margin_of_error,
             c.unit, c.vintage, c.as_of, c.source_id,
             c.source_name, c.source_url, c.retrieved_at
        FROM county_statistics c
        JOIN latest l ON l.vintage = c.vintage AND l.source_id = c.source_id
       WHERE c.metric = ${metric} AND length(c.fips) = ${COUNTY_FIPS_LENGTH}
       ORDER BY c.fips
    `;
    if (rows.length === 0) return null;
    const [first] = rows;
    const state = await this.db.$queryRaw<{ value: string }[]>`
      SELECT value::text AS value
        FROM county_statistics
       WHERE fips = ${first.fips.slice(0, 2)}
         AND metric = ${metric} AND vintage = ${first.vintage}
         AND source_id = ${first.source_id}
    `;
    const retrievedAt = rows.reduce(
      (latest, r) => (r.retrieved_at > latest ? r.retrieved_at : latest),
      first.retrieved_at,
    );
    return {
      metric,
      unit: first.unit,
      vintage: first.vintage,
      asOf: first.as_of.toISOString().slice(0, 10),
      stateValue: numberOrNull(state[0]?.value ?? null),
      sourceName: first.source_name,
      sourceUrl: first.source_url,
      retrievedAt,
      counties: rows.map((r) => ({
        fips: r.fips,
        value: Number(r.value),
        marginOfError: numberOrNull(r.margin_of_error),
      })),
    };
  }
}
