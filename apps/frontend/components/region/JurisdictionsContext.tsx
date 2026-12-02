"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useQuery } from "@apollo/client/react";
import { useAuth } from "@/lib/auth-context";
import {
  JURISDICTIONS_BY_IDS,
  MY_JURISDICTIONS,
  type JurisdictionData,
  type JurisdictionsByIdsData,
  type MyJurisdictionsData,
  type UserJurisdictionData,
} from "@/lib/graphql/region";
import { findByType } from "@/lib/region-stack";
import {
  clearVisitorJurisdictionIds,
  clearVisitorLocation,
  parseVisitorCounty,
  parseVisitorJurisdictionIds,
  subscribeVisitorCounty,
  subscribeVisitorLocation,
  visitorCountySnapshot,
  visitorLocationSnapshot,
  writeVisitorCounty,
  writeVisitorJurisdictionIds,
} from "@/lib/visitor-location";

/**
 * Where the reader's districts came from: their account's saved address, or
 * a location a visitor set on this device (#1456). `null` while sign-in
 * state is still being read, when neither query should run yet.
 */
export type JurisdictionSource = "account" | "device" | null;

export interface JurisdictionsState {
  readonly jurisdictions: readonly UserJurisdictionData[];
  readonly loading: boolean;
  readonly error: unknown;
  readonly source: JurisdictionSource;
  /**
   * The reader's own county, by FIPS code (#1479): the county their
   * districts resolved to, else, for a visitor, the county they chose
   * without an address. The one answer to "which county is yours?", so
   * every page agrees on it.
   */
  readonly homeFips: string | null;
  /** False outside the provider, where nothing can be changed. */
  readonly available: boolean;
  /** A visitor's located districts. Ignored when signed in, where the
   *  location is the account's address and changes in settings. */
  readonly setLocation: (jurisdictions: readonly JurisdictionData[]) => void;
  /** A visitor's county, chosen from the list: step 1 of "Where do you
   *  live?". Ignored when signed in. */
  readonly setCounty: (fips: string) => void;
  /** Forget a visitor's location on this device: districts and county. */
  readonly clearLocation: () => void;
}

const noop = () => {};

const JurisdictionsContext = createContext<JurisdictionsState>({
  jurisdictions: [],
  loading: false,
  error: null,
  source: null,
  homeFips: null,
  available: false,
  setLocation: noop,
  setCounty: noop,
  clearLocation: noop,
});

const countyFipsOf = (rows: readonly UserJurisdictionData[]): string | null =>
  findByType(rows, "COUNTY")?.jurisdiction.fipsCode ?? null;

/** A device location in the shape the region pages already read. */
function fromDevice(rows: readonly JurisdictionData[]): UserJurisdictionData[] {
  return rows.map((jurisdiction) => ({
    resolvedBy: "device",
    resolvedAt: "",
    jurisdiction,
  }));
}

/** No snapshot on the server: the location is unknown until hydration. */
const serverSnapshot = () => null;

function sourceOf(authLoading: boolean, signedIn: boolean): JurisdictionSource {
  if (authLoading) return null;
  return signedIn ? "account" : "device";
}

/**
 * Whether choosing `fips` leaves the stored districts describing somewhere
 * else. With districts but no county known yet (a #1456 location still
 * loading), it can't be told, so the location starts over.
 */
function districtsGoStale(
  fips: string,
  previous: string | null,
  hasDistricts: boolean,
): boolean {
  return hasDistricts && previous !== fips;
}

/** A location `setLocation` was given, and whether storage accepted it. */
interface Located {
  readonly rows: readonly JurisdictionData[];
  readonly persisted: boolean;
}

/**
 * Whether the rows just located still describe this device's location. A
 * persisted location is superseded when storage changes under it (cleared
 * or replaced in another tab); one storage refused lasts the page's life.
 */
function stillCurrent(located: Located | null, storedIds: readonly string[]) {
  if (!located) return false;
  if (!located.persisted) return true;
  const ids = new Set(located.rows.map((r) => r.id));
  return ids.size === storedIds.length && storedIds.every((id) => ids.has(id));
}

/**
 * The reader's resolved jurisdictions, fetched once for the whole region
 * section.
 *
 * This exists so the breadcrumb can name the government it is pointing at
 * ("Sonoma County", not "County") without every page that renders a trail
 * firing its own query. An earlier version put `useQuery` inside
 * `<Breadcrumb>` and it rippled: fourteen pages gained a query they did not
 * ask for, and every test asserting on query variables or call order broke,
 * because the component under test was no longer the only caller.
 *
 * `loading` is exposed so the four region pages can render their skeletons
 * from this one query instead of each opening a second watched query for
 * the same data — which is what they did before, five in total.
 *
 * Signed out (#1456), the districts are the ids a visitor's device kept,
 * restored with `jurisdictionsByIds`. That query and the stored ids are the
 * only copies: `no-cache` keeps the rows out of the persisted Apollo cache,
 * so clearing the location clears it everywhere. `myJurisdictions` never
 * runs for a visitor, whose 401 would otherwise start a session refresh.
 *
 * Consumers get an empty array outside the provider, which the breadcrumb
 * treats as "not known yet" and falls back to the level word.
 */
export function JurisdictionsProvider({
  children,
}: {
  readonly children: ReactNode;
}) {
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const source = sourceOf(authLoading, isAuthenticated);

  const account = useQuery<MyJurisdictionsData>(MY_JURISDICTIONS, {
    skip: source !== "account",
  });

  // A string snapshot, compared by value; null on the server and during
  // hydration so the first client render matches the server's.
  const stored = useSyncExternalStore(
    subscribeVisitorLocation,
    visitorLocationSnapshot,
    serverSnapshot,
  );
  const storedIds = useMemo(
    () => (stored === null ? [] : parseVisitorJurisdictionIds(stored)),
    [stored],
  );

  // What `setLocation` was just given. Spares a round trip right after a
  // lookup, and keeps the location for the page's life when storage refuses.
  const [located, setLocated] = useState<Located | null>(null);
  const current = stillCurrent(located, storedIds);

  // The county a visitor chose, kept beside the districts.
  const storedCountyRaw = useSyncExternalStore(
    subscribeVisitorCounty,
    visitorCountySnapshot,
    serverSnapshot,
  );
  const storedCounty =
    storedCountyRaw === null ? null : parseVisitorCounty(storedCountyRaw);

  // A county chosen while storage refused it.
  const [unsavedCounty, setUnsavedCounty] = useState<string | null>(null);

  const device = useQuery<JurisdictionsByIdsData>(JURISDICTIONS_BY_IDS, {
    variables: { ids: storedIds },
    skip: source !== "device" || current || storedIds.length === 0,
    fetchPolicy: "no-cache",
  });

  const deviceRows = useMemo(
    () =>
      current ? (located?.rows ?? []) : (device.data?.jurisdictionsByIds ?? []),
    [current, located, device.data?.jurisdictionsByIds],
  );
  const deviceFips =
    deviceRows.find((r) => r.type === "COUNTY")?.fipsCode ?? null;

  const setLocation = useCallback(
    (rows: readonly JurisdictionData[]) => {
      if (source !== "device") return;
      const persisted = writeVisitorJurisdictionIds(rows.map((r) => r.id));
      // The districts name the county, and they win over one chosen from
      // the list: an address is the more exact answer.
      const county = rows.find((r) => r.type === "COUNTY")?.fipsCode;
      if (county) writeVisitorCounty(county);
      setLocated({ rows, persisted });
    },
    [source],
  );

  const setCounty = useCallback(
    (fips: string) => {
      if (source !== "device") return;
      // Districts from another county no longer describe where you live:
      // choosing a new county starts the location over.
      const hasDistricts = storedIds.length > 0 || located !== null;
      if (districtsGoStale(fips, deviceFips ?? storedCounty, hasDistricts)) {
        setLocated(null);
        clearVisitorJurisdictionIds();
      }
      // Storage refused: keep the choice for the page's life, as
      // `setLocation` does with districts.
      setUnsavedCounty(writeVisitorCounty(fips) ? null : fips);
    },
    [source, deviceFips, storedCounty, storedIds.length, located],
  );

  const clearLocation = useCallback(() => {
    setLocated(null);
    setUnsavedCounty(null);
    clearVisitorLocation();
  }, []);

  const value = useMemo<JurisdictionsState>(() => {
    const shared = {
      source,
      available: true,
      setLocation,
      setCounty,
      clearLocation,
    };
    if (source === "account") {
      return {
        ...shared,
        jurisdictions: account.data?.myJurisdictions ?? [],
        homeFips: countyFipsOf(account.data?.myJurisdictions ?? []),
        loading: account.loading,
        error: account.error,
      };
    }
    if (source === "device") {
      const jurisdictions = fromDevice(deviceRows);
      return {
        ...shared,
        jurisdictions,
        homeFips: countyFipsOf(jurisdictions) ?? unsavedCounty ?? storedCounty,
        loading: stored === null || device.loading,
        error: device.error,
      };
    }
    return {
      ...shared,
      jurisdictions: [],
      homeFips: null,
      loading: true,
      error: null,
    };
  }, [
    source,
    setLocation,
    setCounty,
    clearLocation,
    account.data?.myJurisdictions,
    account.loading,
    account.error,
    deviceRows,
    device.loading,
    device.error,
    stored,
    storedCounty,
    unsavedCounty,
  ]);

  return (
    <JurisdictionsContext.Provider value={value}>
      {children}
    </JurisdictionsContext.Provider>
  );
}

export function useJurisdictions(): JurisdictionsState {
  return useContext(JurisdictionsContext);
}
