"use client";

import { useMemo } from "react";
import { useQuery } from "@apollo/client/react";
import { useJurisdictions } from "@/components/region/JurisdictionsContext";
import {
  COUNTY_SUPERVISORS_AT,
  MY_COUNTY_SUPERVISORS,
  type CountySupervisorsAtData,
  type MyCountySupervisorsData,
  type Representative,
} from "@/lib/graphql/region";
import { useFreshQuery } from "@/lib/use-fresh-query";

const NONE: readonly Representative[] = [];

/**
 * The reader's Board of Supervisors, narrowed to their own seat when their
 * supervisorial district is known (#1136), signed in or not (#1456).
 *
 * Signed in, from the account's saved address (`myCountySupervisors`).
 * Signed out, from the district ids the visitor's device kept
 * (`countySupervisorsAt`), with `no-cache` so the persisted Apollo cache
 * never becomes a second copy of where they live. Only one of the two runs,
 * and the guarded one never runs for a visitor.
 */
export function useCountySupervisors(
  options: { readonly skip?: boolean } = {},
): readonly Representative[] {
  return useCountySupervisorsStatus(options).supervisors;
}

/**
 * {@link useCountySupervisors} with whether the read is still in flight, so
 * a page can wait rather than render "the whole board" and then narrow it
 * to the reader's seat a moment later (#1477).
 */
export function useCountySupervisorsStatus(
  options: { readonly skip?: boolean } = {},
): {
  readonly supervisors: readonly Representative[];
  readonly loading: boolean;
  /** The board is the copy this device saved: the check failed (#1551). */
  readonly saved: boolean;
} {
  const { source, jurisdictions } = useJurisdictions();
  const skip = options.skip ?? false;

  const ids = useMemo(
    () => jurisdictions.map((j) => j.jurisdiction.id),
    [jurisdictions],
  );

  // A board changes when new members take office: checked with the network
  // on every visit, keeping what the device holds when that fails (#1551).
  const account = useFreshQuery<MyCountySupervisorsData>(
    MY_COUNTY_SUPERVISORS,
    {
      skip: skip || source !== "account",
    },
  );
  const device = useQuery<CountySupervisorsAtData>(COUNTY_SUPERVISORS_AT, {
    variables: { ids },
    skip: skip || source !== "device" || ids.length === 0,
    fetchPolicy: "no-cache",
  });

  if (source === "account") {
    return {
      supervisors: account.data?.myCountySupervisors ?? NONE,
      loading: account.loading,
      saved: account.stale,
    };
  }
  if (source === "device") {
    return {
      supervisors: device.data?.countySupervisorsAt ?? NONE,
      loading: device.loading,
      saved: false,
    };
  }
  return { supervisors: NONE, loading: false, saved: false };
}
