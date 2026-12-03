"use client";

import { useEffect, useState } from "react";
import {
  type CountyShapes,
  type JsonFetcher,
  type RegionShapes,
  isCountyFips,
  readRegionShapes,
} from ".";

/**
 * How long one outline request may take. The pages wait for the outlines
 * before drawing (#1111), so a request that never answered would hold them
 * on a skeleton for good; past this it counts as failed, and the page draws
 * without the map, as it does on any other failure.
 */
export const SHAPE_READ_TIMEOUT_MS = 8_000;

/** The browser's fetch: its HTTP cache honours each file's own max-age. */
export const browserJson: JsonFetcher = async (url) => {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(SHAPE_READ_TIMEOUT_MS),
    });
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
  return useShapeFileState(key, load).value;
}

/** A read's answer, and whether it has one yet: null alone can't tell
 *  "still loading" from "failed". */
export interface ShapeFileState<T> {
  readonly value: T | null;
  readonly settled: boolean;
}

function useShapeFileState<T>(
  key: string | null,
  load: (key: string) => Promise<T | null>,
): ShapeFileState<T> {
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

  // A skipped read has nothing to wait for.
  if (key === null) return { value: null, settled: true };
  const current = state && state.key === key ? state : null;
  return { value: current?.value ?? null, settled: current !== null };
}

// Module-level, so the effect's dependencies stay stable across renders.
const loadRegion = (type: string) => readRegionShapes(type, browserJson);

/**
 * A county is read through this site's own route, never straight from the
 * shapes host: the county the browser asks for is usually where its reader
 * lives, and a GET would put that beside their address in access logs
 * (app/api/shapes/county). The region layer names no one's county, so it
 * is read directly.
 */
async function loadCounty(fips: string): Promise<CountyShapes | null> {
  if (!isCountyFips(fips)) return null;
  try {
    const response = await fetch("/api/shapes/county", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fips }),
      cache: "no-store",
      signal: AbortSignal.timeout(SHAPE_READ_TIMEOUT_MS),
    });
    return response.ok ? ((await response.json()) as CountyShapes) : null;
  } catch {
    return null;
  }
}

/** A region layer, read in the browser unless `skip` (the server had it). */
export function useRegionShapesFile(
  type: string,
  skip: boolean,
): RegionShapes | null {
  return useShapeFile(skip ? null : type, loadRegion);
}

/**
 * A region layer read in the browser, with whether the read has finished, so
 * a layout can hold the map's place while it loads and give it up only when
 * the read failed (#1476).
 */
export function useRegionShapesFileState(
  type: string,
  skip: boolean,
): ShapeFileState<RegionShapes> {
  return useShapeFileState(skip ? null : type, loadRegion);
}

/**
 * A county's drawing, with whether the read has finished, so a page can wait
 * for it and draw once instead of inserting the shape later (#1111).
 */
export function useCountyShapesFileState(
  fips: string | null | undefined,
  skip: boolean,
): ShapeFileState<CountyShapes> {
  return useShapeFileState(skip || !fips ? null : fips, loadCounty);
}

/** A county's drawing, read in the browser unless `skip`. */
export function useCountyShapesFile(
  fips: string | null | undefined,
  skip: boolean,
): CountyShapes | null {
  return useShapeFile(skip || !fips ? null : fips, loadCounty);
}
