/**
 * Reads whose answer changes after a reader first sees it (#1551), against a
 * real Apollo cache: a returning reader gets the current answer, and one
 * offline keeps what their device holds.
 */
import type { ReactNode } from "react";
import { renderHook, waitFor } from "@testing-library/react";
import {
  ApolloClient,
  ApolloLink,
  InMemoryCache,
  Observable,
  gql,
} from "@apollo/client";
import { ApolloProvider } from "@apollo/client/react";
import { resetFreshQueries, useFreshQuery } from "@/lib/use-fresh-query";

const THRESHOLD = gql`
  query Threshold($fips: String!) {
    threshold(fips: $fips) {
      fips
      signatures
    }
  }
`;

interface ThresholdData {
  threshold: { fips: string; signatures: number; __typename: "T" };
}

const answer = (fips: string, signatures: number): ThresholdData => ({
  threshold: { fips, signatures, __typename: "T" },
});

/** A network that answers with `next`, or fails, and counts each request. */
function network(next: ThresholdData | Error) {
  const calls = { count: 0 };
  const link = new ApolloLink(
    () =>
      new Observable((observer) => {
        calls.count += 1;
        if (next instanceof Error) {
          observer.error(next);
          return;
        }
        observer.next({ data: next });
        observer.complete();
      }),
  );
  return { link, calls };
}

function setup(next: ThresholdData | Error, stored?: ThresholdData) {
  const { link, calls } = network(next);
  const client = new ApolloClient({ link, cache: new InMemoryCache() });
  if (stored) {
    client.writeQuery({
      query: THRESHOLD,
      variables: { fips: stored.threshold.fips },
      data: stored,
    });
  }
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ApolloProvider client={client}>{children}</ApolloProvider>
  );
  return { client, calls, wrapper };
}

describe("useFreshQuery (#1551)", () => {
  beforeEach(() => {
    resetFreshQueries();
  });

  it("gives a returning reader the current answer, not the one their device kept", async () => {
    const { calls, wrapper } = setup(
      answer("06097", 19_746),
      answer("06097", 25_000),
    );
    const { result } = renderHook(
      () =>
        useFreshQuery<ThresholdData>(THRESHOLD, {
          variables: { fips: "06097" },
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(calls.count).toBe(1);
    expect(result.current.data?.threshold.signatures).toBe(19_746);
    expect(result.current.stale).toBe(false);
    expect(result.current.error).toBeUndefined();
  });

  it("keeps what the device holds when the check fails, offline", async () => {
    const { wrapper } = setup(new Error("offline"), answer("06097", 25_000));
    const { result } = renderHook(
      () =>
        useFreshQuery<ThresholdData>(THRESHOLD, {
          variables: { fips: "06097" },
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.data?.threshold.signatures).toBe(25_000);
    expect(result.current.error).toBeUndefined();
    expect(result.current.stale).toBe(true);
  });

  it("reads back what the device holds when it was restored after the read began", async () => {
    // The stored cache is restored asynchronously at start-up, without
    // telling reads already under way, so a failed check has nothing of its
    // own to keep (#1551).
    const { client, wrapper } = setup(new Error("offline"));
    const saved = new InMemoryCache();
    saved.writeQuery({
      query: THRESHOLD,
      variables: { fips: "06097" },
      data: answer("06097", 25_000),
    });
    const { result } = renderHook(
      () =>
        useFreshQuery<ThresholdData>(THRESHOLD, {
          variables: { fips: "06097" },
        }),
      { wrapper },
    );
    client.cache.restore(saved.extract());
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data?.threshold.signatures).toBe(25_000);
    expect(result.current.error).toBeUndefined();
  });

  it("shows what the device holds while it checks, rather than waiting", () => {
    const { wrapper } = setup(answer("06097", 19_746), answer("06097", 25_000));
    const { result } = renderHook(
      () =>
        useFreshQuery<ThresholdData>(THRESHOLD, {
          variables: { fips: "06097" },
        }),
      { wrapper },
    );
    expect(result.current.loading).toBe(false);
    expect(result.current.data?.threshold.signatures).toBe(25_000);
  });

  it("checks each read once in a page load, not on every mount", async () => {
    const { calls, wrapper } = setup(answer("06097", 19_746));
    const useRead = () =>
      useFreshQuery<ThresholdData>(THRESHOLD, { variables: { fips: "06097" } });
    const first = renderHook(useRead, { wrapper });
    await waitFor(() => expect(first.result.current.loading).toBe(false));
    first.unmount();
    const second = renderHook(useRead, { wrapper });
    expect(second.result.current.data?.threshold.signatures).toBe(19_746);
    expect(calls.count).toBe(1);
  });

  it("reports the failure when the device holds nothing", async () => {
    const { wrapper } = setup(new Error("offline"));
    const { result } = renderHook(
      () =>
        useFreshQuery<ThresholdData>(THRESHOLD, {
          variables: { fips: "06097" },
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.data).toBeUndefined();
    expect(result.current.error).toBeDefined();
  });

  it("never stands one county's stored answer in for another's", async () => {
    const { wrapper } = setup(new Error("offline"), answer("06001", 25_000));
    const { result } = renderHook(
      () =>
        useFreshQuery<ThresholdData>(THRESHOLD, {
          variables: { fips: "06097" },
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.data).toBeUndefined();
    expect(result.current.error).toBeDefined();
  });

  it("keeps an off-device read out of the cache, and asks the network every time", async () => {
    const { client, calls, wrapper } = setup(answer("06097", 19_746));
    const { result } = renderHook(
      () =>
        useFreshQuery<ThresholdData>(THRESHOLD, {
          variables: { fips: "06097" },
          offDevice: true,
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.data?.threshold.signatures).toBe(19_746);
    expect(calls.count).toBe(1);
    expect(
      client.readQuery({ query: THRESHOLD, variables: { fips: "06097" } }),
    ).toBeNull();
  });

  it("asks nothing when skipped", () => {
    const { calls, wrapper } = setup(answer("06097", 19_746));
    const { result } = renderHook(
      () =>
        useFreshQuery<ThresholdData>(THRESHOLD, {
          variables: { fips: "06097" },
          skip: true,
        }),
      { wrapper },
    );
    expect(result.current.data).toBeUndefined();
    expect(calls.count).toBe(0);
  });
});
