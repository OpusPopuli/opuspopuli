"use client";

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
  readonly loading: boolean;
  readonly error: Error | undefined;
  /** True when the refresh failed and `data` is what this device held. */
  readonly stale: boolean;
}

/**
 * A read of data that changes after a reader first sees it: thresholds after
 * an election is certified, a board after its new members take office, a
 * county's figures after each year's sync (#1551).
 *
 * The Apollo cache is persisted with no expiry, so a cache-first read would
 * keep a returning reader on the answer from their first visit. This one is
 * checked with the network on every visit. When the check fails, the reader
 * keeps the answer this device holds for exactly these variables, and the
 * failure is reported only when there is none: shown beside stored data, it
 * would say the figures couldn't be loaded over figures on screen.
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
  const result = useQuery<TData, TVariables>(query, {
    variables,
    skip,
    fetchPolicy: offDevice ? "no-cache" : "cache-and-network",
  } as useQuery.Options<TData, TVariables>);

  const failed = Boolean(result.error);
  // A failed network check leaves the cached answer beside the error; a
  // response with GraphQL errors clears it, so it is read back from the cache.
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
    loading: result.loading,
    error: data === undefined ? result.error : undefined,
    stale: failed && data !== undefined,
  };
}
