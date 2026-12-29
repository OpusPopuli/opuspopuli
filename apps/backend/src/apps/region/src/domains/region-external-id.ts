/**
 * Region-qualified external ids (#1641).
 *
 * Meeting and representative external ids are globally unique keys, and the
 * sync upserts on them while stamping `regionId`. An id two regions can both
 * produce — a recomposed `{body}-{title}-{date}`, a district number — would
 * let the second region's sync take over the first region's row. Most region
 * configs mint ids with their own prefix, but core must not depend on that, so
 * every id is qualified with the region syncing it before anything matches on
 * it.
 */

/**
 * `externalId` with `regionId` in front, unless it is already there.
 * Idempotent, so an id a region config already qualified is left as it is.
 */
export function qualifyExternalId(
  regionId: string,
  externalId: string,
): string {
  return externalId.startsWith(`${regionId}-`)
    ? externalId
    : `${regionId}-${externalId}`;
}

/**
 * The region a sync writes under, or a throw when there is none. A sync that
 * cannot name its region must not write: its ids would match no stored row,
 * so every record it fetched would be inserted a second time.
 */
export function requireSyncRegion(
  regionId: string | undefined,
  dataType: string,
): string {
  if (!regionId || regionId === 'unknown') {
    throw new Error(
      `Refusing to sync ${dataType} with no region: its ids could not be ` +
        `region-qualified, and would duplicate every stored row (#1641).`,
    );
  }
  return regionId;
}

/** Copies of `items` with external ids qualified by `regionId`. */
export function withRegionQualifiedIds<T extends { externalId: string }>(
  regionId: string,
  items: T[],
): T[] {
  return items.map((item) => ({
    ...item,
    externalId: qualifyExternalId(regionId, item.externalId),
  }));
}
