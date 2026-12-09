import { Injectable, Optional } from '@nestjs/common';
import { DbService } from '@opuspopuli/relationaldb-provider';
import { JurisdictionTypeGQL } from './models/jurisdiction.model';
import type {
  LegislativeChamberModel,
  StateLegislatureModel,
} from './models/state-legislature.model';
import { RegionCacheService } from './region-cache.service';

/** The legislative chambers, lower then upper. */
export const CHAMBER_TYPES: readonly JurisdictionTypeGQL[] = [
  JurisdictionTypeGQL.STATE_ASSEMBLY_DISTRICT,
  JurisdictionTypeGQL.STATE_SENATE_DISTRICT,
];

interface ChamberRow {
  type: string;
  districts: number;
  source_name: string;
  source_url: string;
  retrieved_at: Date;
  sources: number;
}

/**
 * Read side for the legislature of the state a county is in (#1553): how
 * many districts each chamber has, counted from the drawn district map,
 * whose rows carry the source they were drawn from.
 *
 * The state is the county's by its FIPS code's first two digits, through
 * the STATE row's own code, so no table of states lives here.
 *
 * Cached per county: the answer moves only when boundaries are redrawn.
 *
 * Public records only.
 */
@Injectable()
export class StateLegislatureQueryService {
  constructor(
    private readonly db: DbService,
    @Optional() private readonly cache?: RegionCacheService,
  ) {}

  forCounty(fips: string): Promise<StateLegislatureModel> {
    return this.cache
      ? this.cache.cachedQuery(`jurisdictions:stateLegislature:${fips}`, () =>
          this.read(fips),
        )
      : this.read(fips);
  }

  private async read(fips: string): Promise<StateLegislatureModel> {
    const stateFips = fips.slice(0, 2);
    const rows = await this.db.$queryRaw<ChamberRow[]>`
      WITH state AS (
        SELECT state_code FROM jurisdictions
         WHERE type = 'STATE' AND fips_code = ${stateFips}
         LIMIT 1
      ),
      drawn AS (
        SELECT DISTINCT ON (j.id)
               j.id, j.type::text AS type,
               s.source_name, s.source_url, s.retrieved_at
          FROM jurisdictions j
          JOIN state ON state.state_code = j.state_code
          JOIN jurisdiction_shapes s ON s.jurisdiction_id = j.id
         WHERE j.type::text = ANY(${CHAMBER_TYPES}::text[])
         ORDER BY j.id, s.retrieved_at DESC
      )
      SELECT type,
             COUNT(*)::int AS districts,
             MIN(source_name) AS source_name,
             MIN(source_url) AS source_url,
             MAX(retrieved_at) AS retrieved_at,
             COUNT(DISTINCT (source_name, source_url))::int AS sources
        FROM drawn
       GROUP BY type
    `;
    const chambers = CHAMBER_TYPES.flatMap((type) => {
      const row = rows.find((r) => r.type === type);
      return row && row.sources === 1 ? [toChamber(row, type)] : [];
    });
    return { fips, chambers };
  }
}

function toChamber(
  row: ChamberRow,
  type: JurisdictionTypeGQL,
): LegislativeChamberModel {
  return {
    type,
    districts: row.districts,
    sourceName: row.source_name,
    sourceUrl: row.source_url,
    retrievedAt: row.retrieved_at,
  };
}
