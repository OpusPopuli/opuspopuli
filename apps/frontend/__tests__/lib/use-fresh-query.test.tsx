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
import { useFreshQuery } from "@/lib/use-fresh-query";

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
    expect(result.current.stale).toBe(true);
    expect(result.current.error).toBeUndefined();
  });

  it("keeps what the device holds when the server answers with errors, which clears the read", async () => {
    const link = new ApolloLink(
      () =>
        new Observable((observer) => {
          observer.next({ errors: [{ message: "down" }] });
          observer.complete();
        }),
    );
    const client = new ApolloClient({ link, cache: new InMemoryCache() });
    client.writeQuery({
      query: THRESHOLD,
      variables: { fips: "06097" },
      data: answer("06097", 25_000),
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <ApolloProvider client={client}>{children}</ApolloProvider>
    );
    const { result } = renderHook(
      () =>
        useFreshQuery<ThresholdData>(THRESHOLD, {
          variables: { fips: "06097" },
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.data?.threshold.signatures).toBe(25_000);
    expect(result.current.stale).toBe(true);
    expect(result.current.error).toBeUndefined();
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
    expect(result.current.stale).toBe(false);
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
