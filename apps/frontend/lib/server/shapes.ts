import {
  COUNTY_SHAPES_QUERY,
  isCountyFips,
  REGION_SHAPES_QUERY,
  type CountyShapesData,
  type RegionShapesData,
} from "../graphql/shapes";
import { type EdgeReadOptions, edgeQuery } from "./edge-read";

/**
 * Shapes change only when a region's boundaries are reloaded, so a day would
 * do — but the gateway answers a failed read with HTTP 200 and an error, and
 * the edge caches that too. An hour bounds how long a blip is pinned there.
 */
const SHAPES_TTL_SECONDS = 3_600;

/**
 * These reads hold up the page's first byte, and the browser asks again when
 * one fails, so a slow gateway costs the drawing rather than the page.
 */
const SHAPES_TIMEOUT_MS = 1_500;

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
  if (!isCountyFips(fips)) return null;
  const data = await edgeQuery<CountyShapesData>(
    COUNTY_SHAPES_QUERY,
    { fips },
    { ttl: SHAPES_TTL_SECONDS, timeoutMs: SHAPES_TIMEOUT_MS, ...options },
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
    { ttl: SHAPES_TTL_SECONDS, timeoutMs: SHAPES_TIMEOUT_MS, ...options },
  );
  return data?.regionShapes ?? null;
}
