import { renderHook, waitFor } from "@testing-library/react";
import {
  browserJson,
  useCountyShapesFile,
  useRegionShapesFile,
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

const fetchMock = jest.fn((url: string) =>
  Promise.resolve({
    ok: url in FILES,
    json: () => Promise.resolve(FILES[url]),
  } as Response),
);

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

  it("reads nothing without a county", () => {
    const { result } = renderHook(() => useCountyShapesFile(undefined, false));
    expect(result.current).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
