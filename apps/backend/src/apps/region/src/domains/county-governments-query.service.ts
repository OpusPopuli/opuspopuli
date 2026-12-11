import { Injectable, Optional } from '@nestjs/common';
import { inEffectSql } from 'src/common/geocoding/in-effect';
import { DbService } from '@opuspopuli/relationaldb-provider';
import {
  type JurisdictionLevelGQL,
  type JurisdictionModel,
  JurisdictionTypeGQL,
} from './models/jurisdiction.model';
import type { CountyGovernmentsModel } from './models/county-governments.model';
import { RegionCacheService } from './region-cache.service';

/** The school-district types: one government each, whichever kind. */
const SCHOOL_DISTRICT_TYPES: readonly JurisdictionTypeGQL[] = [
  JurisdictionTypeGQL.SCHOOL_DISTRICT_UNIFIED,
  JurisdictionTypeGQL.SCHOOL_DISTRICT_ELEMENTARY,
  JurisdictionTypeGQL.SCHOOL_DISTRICT_HIGH,
];

/**
 * The least share of a government's own area inside a county for it to
 * count there. Neighbours that only touch the line come to 0%; a district
 * that genuinely serves two counties counts in both.
 */
export const MIN_SHARE_IN_COUNTY = 0.01;

interface GovernmentRow {
  id: string;
  name: string;
  type: string;
  level: string;
  state_code: string;
  fips_code: string | null;
  ocd_id: string | null;
}

/**
 * Read side for the governments that share a county (#1484).
 *
 * By geometry, not by parent: cities and school districts carry no parent
 * county, and districts cross county lines. The shares are planar, which a
 * 1% threshold doesn't notice, and a government wholly inside the county
 * skips the area sum: Los Angeles answers in tens of milliseconds where the
 * geodesic areas took seconds.
 *
 * Boundaries are stored as their source drew them, and some sources draw
 * invalid polygons; GEOS can refuse to intersect one, which would fail the
 * whole county. Each is repaired here (ST_MakeValid) only when invalid, as
 * the shapes builder does, leaving the stored geometry to address
 * placement as it is.
 *
 * Cached per county: the answer moves only when boundaries are reloaded.
 * A reload shows within the cache's lifetime.
 *
 * Public records only.
 */
@Injectable()
export class CountyGovernmentsQueryService {
  constructor(
    private readonly db: DbService,
    @Optional() private readonly cache?: RegionCacheService,
  ) {}

  forCounty(fips: string): Promise<CountyGovernmentsModel> {
    return this.cache
      ? this.cache.cachedQuery(`jurisdictions:countyGovernments:${fips}`, () =>
          this.read(fips),
        )
      : this.read(fips);
  }

  private async read(fips: string): Promise<CountyGovernmentsModel> {
    const county = await this.db.$queryRaw<{ found: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM jurisdictions
         WHERE type = 'COUNTY' AND fips_code = ${fips} AND boundary IS NOT NULL
      ) AS found
    `;
    if (!county?.[0]?.found) {
      return { fips, loaded: false, cities: [], schoolDistricts: [] };
    }

    const rows = await this.db.$queryRaw<GovernmentRow[]>`
      WITH c AS (
        SELECT boundary, CASE WHEN ST_IsValid(boundary::geometry) THEN boundary::geometry
                    ELSE ST_CollectionExtract(ST_MakeValid(boundary::geometry), 3) END AS g
          FROM jurisdictions
         WHERE type = 'COUNTY' AND fips_code = ${fips}
      ),
      candidates AS (
        SELECT j.id, j.name, j.type::text AS type, j.level::text AS level,
               j.state_code, j.fips_code, j.ocd_id,
               CASE WHEN ST_IsValid(j.boundary::geometry) THEN j.boundary::geometry
                    ELSE ST_CollectionExtract(ST_MakeValid(j.boundary::geometry), 3) END AS g
          FROM jurisdictions j, c
         WHERE j.type::text = ANY(${[JurisdictionTypeGQL.CITY, ...SCHOOL_DISTRICT_TYPES]}::text[])
           AND j.boundary && c.boundary
           AND ${inEffectSql('j')}
      )
      SELECT d.id, d.name, d.type, d.level, d.state_code, d.fips_code, d.ocd_id
        FROM candidates d, c
       WHERE ST_Area(d.g) > 0
         AND (ST_CoveredBy(d.g, c.g)
              OR (ST_Intersects(d.g, c.g)
                  AND ST_Area(ST_Intersection(d.g, c.g)) >= ${MIN_SHARE_IN_COUNTY} * ST_Area(d.g)))
       ORDER BY d.name, d.id
    `;

    const governments = rows.map(toJurisdiction);
    return {
      fips,
      loaded: true,
      cities: governments.filter((g) => g.type === JurisdictionTypeGQL.CITY),
      schoolDistricts: governments.filter((g) =>
        SCHOOL_DISTRICT_TYPES.includes(g.type),
      ),
    };
  }
}

function toJurisdiction(row: GovernmentRow): JurisdictionModel {
  return {
    id: row.id,
    name: row.name,
    type: row.type as JurisdictionTypeGQL,
    level: row.level as JurisdictionLevelGQL,
    stateCode: row.state_code,
    fipsCode: row.fips_code ?? undefined,
    ocdId: row.ocd_id ?? undefined,
  };
}
