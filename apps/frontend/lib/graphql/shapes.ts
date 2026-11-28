import { gql } from "@apollo/client";

/**
 * Map shapes (#1475, #1498): ready-to-draw SVG path data the region sync
 * builds from each layer's display geometry. The browser draws `<path d>`
 * and nothing else — no map library, no projection, no geometry bundled.
 *
 * These lines are never used to tell a reader which district they're in:
 * that comes from the geocoder and PostGIS on the full boundaries.
 */

export interface ShapeSource {
  name: string;
  url: string;
  retrievedAt: string;
}

export interface MapShape {
  jurisdictionId: string;
  fipsCode: string | null;
  name: string;
  type: string;
  /** In the frame's viewBox units. Empty when every part is in the inset. */
  path: string;
  /** Outlying parts, in the inset's viewBox units. */
  insetPath: string | null;
  source: ShapeSource;
}

export interface ShapeFit {
  gapShare: number;
  overlapShare: number;
  bestEffort: boolean;
}

export interface CountyShapes {
  fips: string;
  /** [minX, minY, width, height]. */
  viewBox: number[];
  outline: MapShape;
  districts: MapShape[];
  inset: { viewBox: number[] } | null;
  fit: ShapeFit | null;
}

export interface CountyShapesData {
  countyShapes: CountyShapes | null;
}

const SHAPE_FIELDS = `
  jurisdictionId
  fipsCode
  name
  type
  path
  insetPath
  source { name url retrievedAt }
`;

/**
 * One county's outline and its districts. Public and identical for every
 * reader, so the server reads it as a cacheable GET (lib/server/shapes) and
 * the browser through Apollo when only the browser knows the county.
 */
export const COUNTY_SHAPES_QUERY = `
  query CountyShapes($fips: String!) {
    countyShapes(fips: $fips) {
      fips
      viewBox
      outline { ${SHAPE_FIELDS} }
      districts { ${SHAPE_FIELDS} }
      inset { viewBox }
      fit { gapShare overlapShare bestEffort }
    }
  }
`;

export const COUNTY_SHAPES = gql(COUNTY_SHAPES_QUERY);

/**
 * A county FIPS code: two state digits, three county digits. `fips` comes
 * from the URL, so anything else is never sent to the gateway.
 */
export const isCountyFips = (fips: string | null | undefined): fips is string =>
  typeof fips === "string" && /^\d{5}$/.test(fips);

export interface RegionShapes {
  /** [minX, minY, width, height]. */
  viewBox: number[];
  shapes: MapShape[];
}

export interface RegionShapesData {
  regionShapes: RegionShapes | null;
}

/**
 * Whole layers in the region's shared frame: [COUNTY] for the statewide map.
 * Inset paths are a county frame's; the region frame draws every part.
 */
export const REGION_SHAPES_QUERY = `
  query RegionShapes($types: [JurisdictionType!]!) {
    regionShapes(types: $types) {
      viewBox
      shapes {
        jurisdictionId
        fipsCode
        name
        type
        path
        insetPath
        source { name url retrievedAt }
      }
    }
  }
`;

export const REGION_SHAPES = gql(REGION_SHAPES_QUERY);
