import { renderHook, waitFor } from "@testing-library/react";
import {
  SHAPE_READ_TIMEOUT_MS,
  browserJson,
  useCountyShapesFile,
  useCountyShapesFileState,
  useRegionShapesFile,
  useRegionShapesFileState,
} from "@/lib/shapes/use-shape-file";

const BASE = "http://localhost:8000/storage/v1/object/public/shapes/";
const V = "0123456789abcdef";
const MANIFEST = {
  schema: 1,
  version: V,
  publishedAt: "2026-11-28T00:00:00.000Z",
  region: { COUNTY: `${V}/region-COUNTY.json` },
  counties: {
    "06075": `${V}/county-06075.json`,
    "06097": `${V}/county-06097.json`,
  },
};
const FILES: Record<string, unknown> = {
  [`${BASE}manifest.json`]: MANIFEST,
  [`${BASE}${V}/region-COUNTY.json`]: { viewBox: [0, 0, 1, 1], shapes: [] },
  [`${BASE}${V}/county-06075.json`]: { fips: "06075" },
  [`${BASE}${V}/county-06097.json`]: { fips: "06097" },
};

/** The shapes host by URL; this site's county route by the FIPS posted. */
const fetchMock = jest.fn((url: string, init?: RequestInit) => {
  if (url === "/api/shapes/county") {
    const { fips } = JSON.parse(String(init?.body)) as { fips: string };
    const body = FILES[`${BASE}${V}/county-${fips}.json`];
    return Promise.resolve({
      ok: body !== undefined,
      json: () => Promise.resolve(body),
    } as Response);
  }
  return Promise.resolve({
    ok: url in FILES,
    json: () => Promise.resolve(FILES[url]),
  } as Response);
});

beforeEach(() => {
  fetchMock.mockClear();
  global.fetch = fetchMock as unknown as typeof fetch;
});

describe("browserJson (#1498)", () => {
  it("is the body on success and null on a miss or a throw", async () => {
    expect(await browserJson(`${BASE}manifest.json`, 60)).toEqual(MANIFEST);
    expect(await browserJson(`${BASE}nope.json`, 60)).toBeNull();
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    expect(await browserJson(`${BASE}manifest.json`, 60)).toBeNull();
  });
});

describe("useRegionShapesFile (#1498)", () => {
  it("reads the layer when the server didn't have it", async () => {
    const { result } = renderHook(() => useRegionShapesFile("COUNTY", false));
    await waitFor(() =>
      expect(result.current).toEqual({ viewBox: [0, 0, 1, 1], shapes: [] }),
    );
  });

  it("reads nothing when skipped", () => {
    const { result } = renderHook(() => useRegionShapesFile("COUNTY", true));
    expect(result.current).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("useCountyShapesFile (#1498)", () => {
  it("drops the previous county's drawing when the county changes", async () => {
    const { result, rerender } = renderHook(
      ({ fips }) => useCountyShapesFile(fips, false),
      { initialProps: { fips: "06075" } },
    );
    await waitFor(() => expect(result.current).toEqual({ fips: "06075" }));

    rerender({ fips: "06097" });
    // Never the old county under the new one's name, even for a render.
    expect(result.current).toBeNull();
    await waitFor(() => expect(result.current).toEqual({ fips: "06097" }));
  });

  it("asks this site for the county in a POST body, never the shapes host by URL", async () => {
    const { result } = renderHook(() => useCountyShapesFile("06075", false));
    await waitFor(() => expect(result.current).toEqual({ fips: "06075" }));

    const urls = fetchMock.mock.calls.map(([url]) => url);
    expect(urls).toEqual(["/api/shapes/county"]);
    expect(urls.some((u) => u.includes("06075"))).toBe(false);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "POST" });
  });

  it("reads nothing without a county", () => {
    const { result } = renderHook(() => useCountyShapesFile(undefined, false));
    expect(result.current).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

/**
 * #1111: the pages wait for the outlines, so a request that never answers
 * must still end, as a failure, or a page would stay on its skeleton.
 */
describe("an outline request that never answers", () => {
  /** A fetch that answers only by failing once its signal fires. */
  const hanging = jest.fn(
    (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) reject(signal.reason);
        signal?.addEventListener("abort", () => reject(signal.reason));
      }),
  );

  beforeEach(() => {
    hanging.mockClear();
    global.fetch = hanging as unknown as typeof fetch;
    // The timeout, already spent.
    jest
      .spyOn(AbortSignal, "timeout")
      .mockImplementation(() => AbortSignal.abort(new Error("TimeoutError")));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("asks for each file with a time limit", async () => {
    expect(await browserJson(`${BASE}manifest.json`, 60)).toBeNull();
    expect(AbortSignal.timeout).toHaveBeenCalledWith(SHAPE_READ_TIMEOUT_MS);
    expect(hanging.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  it("settles a region read as failed", async () => {
    const { result } = renderHook(() =>
      useRegionShapesFileState("COUNTY", false),
    );
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(result.current.value).toBeNull();
  });

  it("settles a county read as failed", async () => {
    const { result } = renderHook(() =>
      useCountyShapesFileState("06097", false),
    );
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(result.current.value).toBeNull();
  });
});
