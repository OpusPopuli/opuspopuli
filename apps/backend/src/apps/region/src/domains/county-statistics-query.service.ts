import { Injectable } from '@nestjs/common';
import { DbService } from '@opuspopuli/relationaldb-provider';
import type { CountyStatisticModel } from './models/county-statistic.model';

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
      marginOfError:
        r.margin_of_error === null ? null : Number(r.margin_of_error),
      unit: r.unit,
      vintage: r.vintage,
      asOf: r.as_of.toISOString().slice(0, 10),
      stateValue: r.state_value === null ? null : Number(r.state_value),
      sourceName: r.source_name,
      sourceUrl: r.source_url,
      retrievedAt: r.retrieved_at,
    }));
  }
}
