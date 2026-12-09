import { JurisdictionLevelGQL } from './models/jurisdiction.model';
import type { ResultJurisdictionModel } from './models/region-search.model';

/**
 * Which jurisdiction a search result belongs to (#1180, #1561), from the
 * region its row was ingested under: a bill's `region_id`, a proposition's
 * `region_plugin_name`. Each names a region plugin, whose own record gives
 * the name and the level, so a county's measure reads as the county's and a
 * second region's bills as that region's, with nothing written in code.
 *
 * A legislative committee has no region column: committees are scraped
 * from the state legislature, so a committee's jurisdiction is the enabled
 * state-level region.
 */

/** The fields of a region plugin's record a result's jurisdiction needs. */
export interface RegionPluginRef {
  readonly name: string;
  readonly displayName: string;
  readonly fipsCode: string | null;
  readonly enabled: boolean;
}

/**
 * A region's level, from the shape of its Census FIPS code: two digits a
 * state, five a county, seven a place. The one region with no code is the
 * nation.
 */
export function levelOfFips(fips: string | null): JurisdictionLevelGQL {
  if (fips === null || fips === '') return JurisdictionLevelGQL.FEDERAL;
  if (fips.length === 2) return JurisdictionLevelGQL.STATE;
  if (fips.length === 5) return JurisdictionLevelGQL.COUNTY;
  return JurisdictionLevelGQL.MUNICIPAL;
}

/** The jurisdiction of a region plugin's record. */
function jurisdictionOfPlugin(
  plugin: RegionPluginRef,
): ResultJurisdictionModel {
  return {
    level: levelOfFips(plugin.fipsCode),
    name: plugin.displayName,
    id: plugin.name,
  };
}

export type JurisdictionLookup = (
  regionId: string | null,
) => ResultJurisdictionModel;

/**
 * A lookup from a row's region id to its jurisdiction, over the region
 * plugins' records. A region id with no record (its plugin since removed)
 * keeps its id as its name: the row is still that region's, and the reader
 * is told which, even without its display name. Its level can't be read
 * from a record that is gone; it is given as STATE, the level the bill and
 * committee corpora are scraped at.
 */
export function jurisdictionLookup(
  plugins: readonly RegionPluginRef[],
): JurisdictionLookup {
  const byName = new Map(plugins.map((p) => [p.name, p]));
  const state = [...plugins]
    .filter((p) => p.enabled && p.fipsCode?.length === 2)
    .sort((a, b) => a.name.localeCompare(b.name))[0];
  return (regionId) => {
    const plugin = regionId === null ? state : byName.get(regionId);
    if (plugin) return jurisdictionOfPlugin(plugin);
    return {
      level: JurisdictionLevelGQL.STATE,
      name: regionId ?? '',
      id: regionId,
    };
  };
}
