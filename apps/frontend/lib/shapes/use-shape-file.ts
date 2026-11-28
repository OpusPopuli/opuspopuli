"use client";

import { useEffect, useState } from "react";
import {
  type JsonFetcher,
  readCountyShapes,
  readRegionShapes,
  type CountyShapes,
  type RegionShapes,
} from ".";

/** The browser's fetch: its HTTP cache honours each file's own max-age. */
export const browserJson: JsonFetcher = async (url) => {
  try {
    const response = await fetch(url);
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
};

/**
 * Reads a published shape file in the browser, keyed so a new key drops the
 * previous answer. Null while loading, when skipped, and on any failure.
 */
function useShapeFile<T>(
  key: string | null,
  load: (key: string) => Promise<T | null>,
): T | null {
  const [state, setState] = useState<{ key: string; value: T | null } | null>(
    null,
  );

  useEffect(() => {
    if (key === null) return;
    let live = true;
    load(key).then((value) => {
      if (live) setState({ key, value });
    });
    return () => {
      live = false;
    };
  }, [key, load]);

  return state && state.key === key ? state.value : null;
}

// Module-level, so the effect's dependencies stay stable across renders.
const loadRegion = (type: string) => readRegionShapes(type, browserJson);
const loadCounty = (fips: string) => readCountyShapes(fips, browserJson);

/** A region layer, read in the browser unless `skip` (the server had it). */
export function useRegionShapesFile(
  type: string,
  skip: boolean,
): RegionShapes | null {
  return useShapeFile(skip ? null : type, loadRegion);
}

/** A county's drawing, read in the browser unless `skip`. */
export function useCountyShapesFile(
  fips: string | null | undefined,
  skip: boolean,
): CountyShapes | null {
  return useShapeFile(skip || !fips ? null : fips, loadCounty);
}
