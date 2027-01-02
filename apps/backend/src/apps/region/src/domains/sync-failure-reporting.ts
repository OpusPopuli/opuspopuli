import { DataType } from '@opuspopuli/region-provider';

/**
 * Sync failures reported as failures, against the type that failed (#1646).
 */

/**
 * A sync whose service is not wired. Thrown, not a zero result: a module that
 * lost a provider would otherwise report "0 processed, 0 errors" on every run,
 * which reads as a quiet day. `runPluginSync` records it against the type.
 */
export function notWired(sync: string, missing: string): Error {
  return new Error(`${sync} sync is not wired: ${missing} is not provided`);
}

const DATA_TYPES = new Set<string>(Object.values(DataType));

/**
 * The types a stored county config would have synced: those with at least one
 * source not declared unavailable, the rule `DeclarativeRegionPlugin` applies.
 * Read from the raw config because the plugin could not be built from it.
 */
function declaredReadableTypes(config: unknown): DataType[] {
  const sources = (config as { dataSources?: unknown } | null)?.dataSources;
  if (!Array.isArray(sources)) return [];
  const types = new Set<DataType>();
  for (const source of sources) {
    const { dataType, unavailable } = (source ?? {}) as {
      dataType?: unknown;
      unavailable?: unknown;
    };
    if (
      typeof dataType === 'string' &&
      DATA_TYPES.has(dataType) &&
      !unavailable
    ) {
      types.add(dataType as DataType);
    }
  }
  return [...types];
}

/**
 * The types to record a failure against when a county plugin cannot be built:
 * those it declares, limited to the ones requested. When its config names no
 * readable type, every type requested (or every type), so the failure is never
 * left without a result. A requested type the county does not declare gets
 * none, as a successful run would give.
 */
export function typesForFailedBuild(
  config: unknown,
  requested?: string[],
): DataType[] {
  const declared = declaredReadableTypes(config);
  const candidates =
    declared.length > 0 ? declared : (Object.values(DataType) as DataType[]);
  return requested
    ? candidates.filter((t) => requested.includes(t))
    : candidates;
}
