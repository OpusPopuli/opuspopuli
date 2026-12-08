"use client";

import { useMemo } from "react";
import { findByType } from "@/lib/region-stack";
import {
  GET_COUNTY_THRESHOLDS,
  type CountyThresholdsData,
} from "@/lib/graphql/counties";
import { useJurisdictions } from "@/components/region/JurisdictionsContext";
import { useFreshQuery } from "@/lib/use-fresh-query";

export interface HomeCounty {
  readonly fips: string;
  readonly name: string;
}

/**
 * The reader's own county, named (#1479). Named by their districts when
 * they have them; a visitor who chose a county without an address has only
 * its code, so the name comes from the public county list, which every
 * county page reads too: checked once a page load, then read from the cache.
 */
export function useHomeCounty(): HomeCounty | null {
  const { jurisdictions, homeFips } = useJurisdictions();
  const located = findByType(jurisdictions, "COUNTY")?.jurisdiction;
  const fromDistricts = located?.fipsCode === homeFips ? located : undefined;

  const list = useFreshQuery<CountyThresholdsData>(GET_COUNTY_THRESHOLDS, {
    skip: !homeFips || fromDistricts !== undefined,
  });

  return useMemo(() => {
    if (!homeFips) return null;
    if (fromDistricts) return { fips: homeFips, name: fromDistricts.name };
    const listed = list.data?.countyThresholds.find((c) => c.fips === homeFips);
    return listed ? { fips: homeFips, name: listed.name } : null;
  }, [homeFips, fromDistricts, list.data]);
}
