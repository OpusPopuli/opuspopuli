"use client";

import { useEffect, useMemo } from "react";
import type {
  DocumentNode,
  OperationVariables,
  TypedDocumentNode,
} from "@apollo/client";
import { useApolloClient, useQuery } from "@apollo/client/react";

export interface FreshQueryOptions<TVariables> {
  readonly variables?: TVariables;
  readonly skip?: boolean;
  /**
   * Keep the answer off the device entirely: a visitor's location and what
   * it resolves to are never persisted (#1456). Such a read always goes to
   * the network, and has nothing stored to fall back to.
   */
  readonly offDevice?: boolean;
}

export interface FreshQueryResult<TData> {
  readonly data: TData | undefined;
  /** True only while there is nothing to show yet, not while refreshing. */
  readonly loading: boolean;
  readonly error: Error | undefined;
  /**
   * True when the check failed and `data` is the copy this device saved
   * earlier: shown, but said to be a saved copy, since it may be out of date.
   */
  readonly stale: boolean;
}

/**
 * The reads checked with the network in this page load, by operation and
 * variables. Each is checked once: after that the cache holds this load's
 * answer, and a component mounting again reads it there.
 */
let checked = new WeakMap<DocumentNode, Set<string>>();

const variablesKey = (variables: unknown): string =>
  JSON.stringify(variables ?? {});

const wasChecked = (query: DocumentNode, variables: unknown): boolean =>
  checked.get(query)?.has(variablesKey(variables)) ?? false;

function markChecked(query: DocumentNode, variables: unknown): void {
  const seen = checked.get(query) ?? new Set<string>();
  seen.add(variablesKey(variables));
  checked.set(query, seen);
}

type Policy = "no-cache" | "cache-first" | "cache-and-network";

function policyOf(offDevice: boolean, alreadyChecked: boolean): Policy {
  if (offDevice) return "no-cache";
  return alreadyChecked ? "cache-first" : "cache-and-network";
}

/** For tests: forget which reads this page load has checked. */
export function resetFreshQueries(): void {
  checked = new WeakMap();
}

/**
 * A read of data that changes after a reader first sees it: thresholds after
 * an election is certified, a board after its new members take office, a
 * county's figures after each year's sync (#1551).
 *
 * The Apollo cache is persisted with no expiry, so a cache-first read would
 * keep a returning reader on the answer from their first visit. This one is
 * checked with the network once in each page load, showing what the device
 * holds meanwhile. When the check fails, the reader keeps that answer, for
 * exactly these variables, and the failure is reported only when there is
 * none: shown beside stored data, it would say the figures couldn't be
 * loaded over figures on screen.
 */
export function useFreshQuery<
  TData,
  TVariables extends OperationVariables = OperationVariables,
>(
  query: DocumentNode | TypedDocumentNode<TData, TVariables>,
  options: FreshQueryOptions<TVariables> = {},
): FreshQueryResult<TData> {
  const { variables, skip = false, offDevice = false } = options;
  const client = useApolloClient();
  // Decided once for each query and variables, so the check landing never
  // flips the policy mid-read, and a new county is checked in its own right.
  const vars = variablesKey(variables);
  const alreadyChecked = useMemo(
    () => wasChecked(query, variables),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by value
    [query, vars],
  );
  const fetchPolicy = policyOf(offDevice, alreadyChecked);

  const result = useQuery<TData, TVariables>(query, {
    variables,
    skip,
    fetchPolicy,
  } as useQuery.Options<TData, TVariables>);

  const failed = Boolean(result.error);
  const answered = !skip && !offDevice && !result.loading && !failed;
  // In an effect: it runs only in the browser, after a render that stood, so
  // neither a server render nor a discarded one records a check.
  useEffect(() => {
    if (answered) markChecked(query, variables);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by value
  }, [answered, query, vars]);

  // A failed check keeps the cached answer beside the error. It is read back
  // from the cache when the read started before the device's stored cache
  // was restored, or after its variables changed, and so has none to keep.
  const data =
    (result.data as TData | undefined) ??
    (failed && !offDevice
      ? (client.readQuery<TData, TVariables>({
          query,
          variables,
        } as Parameters<typeof client.readQuery<TData, TVariables>>[0]) ??
        undefined)
      : undefined);

  return {
    data,
    loading: result.loading && data === undefined,
    error: data === undefined ? result.error : undefined,
    stale: failed && data !== undefined,
  };
}
