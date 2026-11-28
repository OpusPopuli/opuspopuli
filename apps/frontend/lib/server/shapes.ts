import {
  COUNTY_SHAPES_QUERY,
  REGION_SHAPES_QUERY,
  type CountyShapesData,
  type RegionShapesData,
} from "../graphql/shapes";
import { type EdgeReadOptions, edgeQuery } from "./edge-read";

/**
 * Shapes change only when a region's boundaries are reloaded, so the edge
 * may hold a copy for a day; a reload shows up by the next one.
 */
const SHAPES_TTL_SECONDS = 24 * 3_600;

/** A county FIPS code: two state digits, three county digits. */
const COUNTY_FIPS = /^\d{5}$/;

/**
 * One county's shapes, read on the server so the drawing arrives in the
 * page's HTML (#1498). `fips` comes from the URL, so anything that isn't a
 * county code is refused here rather than sent to the gateway. Null on any
 * failure: the page then draws nothing, or lets the browser try.
 */
export async function fetchCountyShapes(
  fips: string | undefined,
  options: Partial<EdgeReadOptions> = {},
): Promise<CountyShapesData["countyShapes"]> {
  if (!fips || !COUNTY_FIPS.test(fips)) return null;
  const data = await edgeQuery<CountyShapesData>(
    COUNTY_SHAPES_QUERY,
    { fips },
    { ttl: SHAPES_TTL_SECONDS, ...options },
  );
  return data?.countyShapes ?? null;
}

/**
 * The region's county outlines, for the landing map. Null on any failure;
 * the browser then asks for them itself.
 */
export async function fetchRegionCountyShapes(
  options: Partial<EdgeReadOptions> = {},
): Promise<RegionShapesData["regionShapes"]> {
  const data = await edgeQuery<RegionShapesData>(
    REGION_SHAPES_QUERY,
    { types: ["COUNTY"] },
    { ttl: SHAPES_TTL_SECONDS, ...options },
  );
  return data?.regionShapes ?? null;
}
