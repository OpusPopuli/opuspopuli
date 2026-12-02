/**
 * Map shapes (#1475, #1498): ready-to-draw SVG path data the region sync
 * builds from each layer's display geometry, then publishes to the node's
 * public storage as static, content-addressed files:
 *
 *   manifest.json                    which version is current (1 min)
 *   <version>/region-<TYPE>.json     one region layer        (1 year)
 *   <version>/county-<fips>.json     one county's drawing    (1 year)
 *
 * The browser draws `<path d>` and nothing else — no map library, no
 * projection, no geometry bundled. These lines are never used to tell a
 * reader which district they're in: that comes from the geocoder and PostGIS
 * on the full boundaries.
 *
 * Readers here work in the browser and on the server alike; each side
 * supplies its own fetch (lib/server/shapes, ./use-shape-file).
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

/** One layer in the region's shared frame: COUNTY for the statewide map. */
export interface RegionShapes {
  /** [minX, minY, width, height]. */
  viewBox: number[];
  shapes: MapShape[];
}

/** What the region worker publishes as `manifest.json`. */
export interface ShapesManifest {
  schema: 1;
  version: string;
  publishedAt: string;
  /** Jurisdiction type → its file, relative to the base URL. */
  region: Record<string, string>;
  /** County FIPS → its file, relative to the base URL. */
  counties: Record<string, string>;
  /**
   * County FIPS → its share card, a 1200×630 PNG (#1113). Absent when the
   * publisher drew none.
   */
  cards?: Record<string, string>;
}

/** Seconds each kind of file may be cached, as the publisher declares. */
export const MANIFEST_MAX_AGE_SECONDS = 60;
export const FILE_MAX_AGE_SECONDS = 365 * 24 * 3_600;

/**
 * GETs a URL and returns its JSON, or null on any failure. The browser and
 * the server each supply one; `maxAgeSeconds` is how long the file says it
 * may be cached, for a fetch that has to be told.
 */
export type JsonFetcher = (
  url: string,
  maxAgeSeconds: number,
) => Promise<unknown>;

/**
 * Where the shapes are published: the node's public `shapes` bucket
 * (opuspopuli-node `terraform output shapes_url`). Inlined at build time.
 * The fallback is the local dev stack's Storage, behind Kong.
 */
export function shapesBaseUrl(): string {
  const base =
    process.env.NEXT_PUBLIC_SHAPES_URL ||
    "http://localhost:8000/storage/v1/object/public/shapes/";
  return base.endsWith("/") ? base : `${base}/`;
}

/**
 * A county FIPS code: two state digits, three county digits. `fips` comes
 * from the URL, so anything else is never sent anywhere.
 */
export const isCountyFips = (fips: string | null | undefined): fips is string =>
  typeof fips === "string" && /^\d{5}$/.test(fips);

/**
 * A manifest path the publisher could have written: `<hex version>/<name>.json`.
 * Anything else — a scheme, a `..`, a query — is refused rather than joined
 * onto the base URL.
 */
const PUBLISHED_PATH = /^[0-9a-f]{16,64}\/[A-Za-z0-9_-]+\.json$/;

/** A share card the publisher could have written (#1113). */
const CARD_PATH = /^[0-9a-f]{16,64}\/card-\d{5}\.png$/;

function isManifest(value: unknown): value is ShapesManifest {
  const m = value as Partial<ShapesManifest> | null;
  return (
    typeof m === "object" &&
    m !== null &&
    m.schema === 1 &&
    typeof m.region === "object" &&
    m.region !== null &&
    typeof m.counties === "object" &&
    m.counties !== null
  );
}

async function readManifest(
  get: JsonFetcher,
  base: string,
): Promise<ShapesManifest | null> {
  const manifest = await get(`${base}manifest.json`, MANIFEST_MAX_AGE_SECONDS);
  return isManifest(manifest) ? manifest : null;
}

async function readPublished<T>(
  path: string | undefined,
  get: JsonFetcher,
  base: string,
): Promise<T | null> {
  if (!path || !PUBLISHED_PATH.test(path)) return null;
  const body = await get(`${base}${path}`, FILE_MAX_AGE_SECONDS);
  return (body as T | null) ?? null;
}

/**
 * One region layer, or null when it isn't published or can't be read.
 * `base` is where to read from; the server may reach the files by another
 * address than the browser does (lib/server/shapes).
 */
export async function readRegionShapes(
  type: string,
  get: JsonFetcher,
  base: string = shapesBaseUrl(),
): Promise<RegionShapes | null> {
  const manifest = await readManifest(get, base);
  return readPublished<RegionShapes>(manifest?.region[type], get, base);
}

/** One county's drawing, or null when it isn't published or can't be read. */
export async function readCountyShapes(
  fips: string | null | undefined,
  get: JsonFetcher,
  base: string = shapesBaseUrl(),
): Promise<CountyShapes | null> {
  if (!isCountyFips(fips)) return null;
  const manifest = await readManifest(get, base);
  return readPublished<CountyShapes>(manifest?.counties[fips], get, base);
}

/**
 * The public address of a county's share card (#1113), or null when none is
 * published. The manifest is read from `readBase`, which on the server may be
 * an internal address, but the URL returned is always on `publicBase`: it is
 * handed to whoever renders the link preview. The card's name carries its
 * version, so a changed figure is a new URL and no preview keeps the old one.
 */
export async function readCountyCardUrl(
  fips: string | null | undefined,
  get: JsonFetcher,
  readBase: string = shapesBaseUrl(),
  publicBase: string = shapesBaseUrl(),
): Promise<string | null> {
  if (!isCountyFips(fips)) return null;
  const manifest = await readManifest(get, readBase);
  const path = manifest?.cards?.[fips];
  return path && CARD_PATH.test(path) ? `${publicBase}${path}` : null;
}
