import {
  type CountyShapes,
  type JsonFetcher,
  type RegionShapes,
  readCountyShapes,
  readCountyCardUrl,
  readRegionShapes,
  shapesBaseUrl,
} from "../shapes";

/**
 * Where the server reads the shapes from. Normally the public URL the
 * browser uses too. `SHAPES_INTERNAL_URL` overrides it for a server that
 * can't reach that address: in the local Docker stack, `localhost:8000` is
 * the frontend container itself, while Kong is `supabase-kong:8000`. Read
 * at request time and never `NEXT_PUBLIC_`, so it stays out of the browser
 * bundle; unset on the Worker, where the public URL works from both sides.
 */
export function serverShapesBaseUrl(): string {
  const internal = process.env.SHAPES_INTERNAL_URL;
  if (!internal) return shapesBaseUrl();
  return internal.endsWith("/") ? internal : `${internal}/`;
}

/**
 * These reads hold up the page's first byte, and the browser reads the same
 * files when one fails, so a slow origin costs the drawing, not the page.
 */
const SHAPES_TIMEOUT_MS = 1_500;

export interface ShapesReadOptions {
  /** For tests. */
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

/**
 * The Worker's fetch of a published shape file. Cloudflare's edge holds each
 * file as long as the publisher declared (`cf.cacheTtl`; Next's own fetch
 * cache is a no-op on the Worker). A missing file is a real 404 here, never
 * a cached success, so nothing on this path can pin a failure.
 */
function edgeJson(options: ShapesReadOptions): JsonFetcher {
  // One deadline for the whole read, manifest and file together: each its
  // own timeout would let a slow origin hold the first byte twice as long.
  const signal = AbortSignal.timeout(options.timeoutMs ?? SHAPES_TIMEOUT_MS);
  return async (url, maxAgeSeconds) => {
    try {
      const response = await (options.fetchImpl ?? fetch)(url, {
        cf: { cacheTtl: maxAgeSeconds, cacheEverything: true },
        signal,
      } as RequestInit);
      return response.ok ? await response.json() : null;
    } catch {
      return null;
    }
  };
}

/**
 * One county's shapes, read on the server so the drawing arrives in the
 * page's HTML (#1498). `fips` comes from the URL; anything that isn't a
 * county code is refused without a request. Null on any failure.
 */
export function fetchCountyShapes(
  fips: string | undefined,
  options: ShapesReadOptions = {},
): Promise<CountyShapes | null> {
  return readCountyShapes(fips, edgeJson(options), serverShapesBaseUrl());
}

/** The region's county outlines, for the landing map. Null on any failure. */
export function fetchRegionCountyShapes(
  options: ShapesReadOptions = {},
): Promise<RegionShapes | null> {
  return readRegionShapes("COUNTY", edgeJson(options), serverShapesBaseUrl());
}

/**
 * The public URL of a county's share card, for its page's metadata (#1113).
 * Null on any failure: the page then has no image, never a broken one.
 */
export function fetchCountyCardUrl(
  fips: string | undefined,
  options: ShapesReadOptions = {},
): Promise<string | null> {
  return readCountyCardUrl(
    fips,
    edgeJson(options),
    serverShapesBaseUrl(),
    shapesBaseUrl(),
  );
}
