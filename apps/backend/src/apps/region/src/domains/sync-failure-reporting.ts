/**
 * Sync failures reported as failures, against the type that failed (#1646).
 */
import { DataType, type SyncResult } from '@opuspopuli/region-provider';

/**
 * The types a sync has a handler for. `syncDataTypeFrom`'s handler map is
 * typed against this list, so the two cannot drift: BOUNDARIES (loaded by
 * its own job) and LOBBYING are not synced, and a failure is never filed
 * under them.
 */
export const SYNCED_DATA_TYPES = [
  DataType.PROPOSITIONS,
  DataType.MEETINGS,
  DataType.REPRESENTATIVES,
  DataType.CAMPAIGN_FINANCE,
  DataType.CIVICS,
  DataType.BILLS,
  DataType.COUNTY_THRESHOLDS,
  DataType.COUNTY_STATISTICS,
  DataType.ELECTION_DATES,
] as const;

export type SyncedDataType = (typeof SYNCED_DATA_TYPES)[number];

/**
 * A sync whose service is not wired. Thrown, not a zero result: a module that
 * lost a provider would otherwise report "0 processed, 0 errors" on every run,
 * which reads as a quiet day. `runPluginSync` records it against the type.
 */
export function notWired(sync: string, missing: string): Error {
  return new Error(`${sync} sync is not wired: ${missing} is not provided`);
}

/** A type's result when it failed before anything was read. */
export function failedResult(
  regionId: string,
  dataType: DataType,
  error: unknown,
): SyncResult {
  return {
    regionId,
    dataType,
    itemsProcessed: 0,
    itemsCreated: 0,
    itemsUpdated: 0,
    itemsSkipped: 0,
    errors: [error instanceof Error ? error.message : String(error)],
    syncedAt: new Date(),
  };
}

const SYNCED = new Set<string>(SYNCED_DATA_TYPES);

/**
 * The synced types a stored config names, and those of them with a source
 * not declared unavailable — the rule `DeclarativeRegionPlugin` applies.
 * Read from the raw config because the plugin could not be built from it.
 */
function declaredTypes(config: unknown): {
  named: DataType[];
  readable: DataType[];
} {
  const sources = (config as { dataSources?: unknown } | null)?.dataSources;
  const named = new Set<DataType>();
  const readable = new Set<DataType>();
  for (const source of Array.isArray(sources) ? sources : []) {
    const { dataType, unavailable } = (source ?? {}) as {
      dataType?: unknown;
      unavailable?: unknown;
    };
    if (typeof dataType !== 'string' || !SYNCED.has(dataType)) continue;
    named.add(dataType as DataType);
    if (!unavailable) readable.add(dataType as DataType);
  }
  return { named: [...named], readable: [...readable] };
}

/**
 * The types to record a failure against when a county plugin cannot be built,
 * limited to the ones requested:
 *
 * - the types its config can read, as a successful run would sync;
 * - when every source it names is declared unavailable, the types it names,
 *   so the build failure still shows rather than passing as a skip;
 * - when its config names no synced type at all (unreadable), every synced
 *   type, so the failure is never left without a result.
 *
 * A requested type the county does not declare gets none.
 */
export function typesForFailedBuild(
  config: unknown,
  requested?: string[],
): DataType[] {
  const { named, readable } = declaredTypes(config);
  let candidates: readonly DataType[] = SYNCED_DATA_TYPES;
  if (readable.length > 0) candidates = readable;
  else if (named.length > 0) candidates = named;
  if (!requested) return [...candidates];
  const wanted = new Set(requested);
  return candidates.filter((t) => wanted.has(t));
}
