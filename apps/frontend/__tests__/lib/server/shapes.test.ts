/**
 * @jest-environment node
 *
 * The server's reads of the published map shapes (#1498): the manifest,
 * then the versioned file it names, each edge-cached for as long as the
 * publisher declared.
 */
import {
  fetchCountyCardUrl,
  fetchCountyShapes,
  fetchRegionCountyShapes,
} from "@/lib/server/shapes";

const BASE = "http://localhost:8000/storage/v1/object/public/shapes/";
const V = "0123456789abcdef";
const MANIFEST = {
  schema: 1,
  version: V,
  publishedAt: "2026-11-28T00:00:00.000Z",
  region: { COUNTY: `${V}/region-COUNTY.json` },
  counties: { "06075": `${V}/county-06075.json` },
};
const COUNTY = { fips: "06075", viewBox: [0, 0, 1000, 1052] };
const REGION = { viewBox: [0, 0, 1000, 1153], shapes: [] };

type Init = { cf: { cacheTtl: number }; signal: AbortSignal };

/** Serves the given bodies by URL; anything else is a 404. */
function serve(files: Record<string, unknown>) {
  return jest.fn((url: string) =>
    Promise.resolve(
      url in files
        ? new Response(JSON.stringify(files[url]), { status: 200 })
        : new Response("not found", { status: 404 }),
    ),
  );
}

const published = (extra: Record<string, unknown> = {}) =>
  serve({
    [`${BASE}manifest.json`]: MANIFEST,
    [`${BASE}${V}/county-06075.json`]: COUNTY,
    [`${BASE}${V}/region-COUNTY.json`]: REGION,
    ...extra,
  });

beforeEach(() => {
  delete process.env.NEXT_PUBLIC_SHAPES_URL;
  delete process.env.SHAPES_INTERNAL_URL;
});

describe("fetchCountyShapes (#1498)", () => {
  it("reads the manifest, then the county's versioned file", async () => {
    const fetchImpl = published();

    expect(await fetchCountyShapes("06075", { fetchImpl })).toEqual(COUNTY);

    const calls = fetchImpl.mock.calls as unknown as [string, Init][];
    expect(calls.map(([url]) => url)).toEqual([
      `${BASE}manifest.json`,
      `${BASE}${V}/county-06075.json`,
    ]);
    // The edge keeps the manifest a minute and a version a year.
    expect(calls[0][1].cf.cacheTtl).toBe(60);
    expect(calls[1][1].cf.cacheTtl).toBe(31_536_000);
    // One deadline for the read as a whole, not one per fetch.
    expect(calls[1][1].signal).toBeInstanceOf(AbortSignal);
    expect(calls[1][1].signal).toBe(calls[0][1].signal);
  });

  it.each([undefined, "", "6075", "060750", "06075x", "../x"])(
    "never sends %p, which names no county, anywhere",
    async (fips) => {
      const fetchImpl = published();
      expect(await fetchCountyShapes(fips, { fetchImpl })).toBeNull();
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );

  it("is null for a county the manifest doesn't list", async () => {
    expect(
      await fetchCountyShapes("06097", { fetchImpl: published() }),
    ).toBeNull();
  });

  it("is null when the manifest or the file is missing", async () => {
    expect(
      await fetchCountyShapes("06075", { fetchImpl: serve({}) }),
    ).toBeNull();
    expect(
      await fetchCountyShapes("06075", {
        fetchImpl: serve({ [`${BASE}manifest.json`]: MANIFEST }),
      }),
    ).toBeNull();
  });

  it("is null when the fetch throws or times out", async () => {
    const fetchImpl = jest.fn(() => Promise.reject(new Error("timeout")));
    expect(await fetchCountyShapes("06075", { fetchImpl })).toBeNull();
  });

  it.each([
    ["another host", "https://evil.example/x.json"],
    ["a parent path", "../secrets.json"],
    ["a query", `${V}/county-06075.json?x=1`],
    ["no version", "county-06075.json"],
  ])("refuses a manifest path to %s", async (_label, path) => {
    const fetchImpl = published({
      [`${BASE}manifest.json`]: {
        ...MANIFEST,
        counties: { "06075": path },
      },
    });

    expect(await fetchCountyShapes("06075", { fetchImpl })).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("ignores a manifest of an unknown schema", async () => {
    const fetchImpl = published({
      [`${BASE}manifest.json`]: { ...MANIFEST, schema: 2 },
    });
    expect(await fetchCountyShapes("06075", { fetchImpl })).toBeNull();
  });

  it("reads from the configured base URL", async () => {
    process.env.NEXT_PUBLIC_SHAPES_URL =
      "https://assets.example.org/storage/v1/object/public/shapes";
    const fetchImpl = serve({});

    await fetchCountyShapes("06075", { fetchImpl });

    expect(fetchImpl.mock.calls[0][0]).toBe(
      "https://assets.example.org/storage/v1/object/public/shapes/manifest.json",
    );
  });

  it("reads both files from SHAPES_INTERNAL_URL when the server has one", async () => {
    // In the Docker stack `localhost` is the frontend container itself.
    process.env.NEXT_PUBLIC_SHAPES_URL =
      "http://localhost:8000/storage/v1/object/public/shapes";
    process.env.SHAPES_INTERNAL_URL =
      "http://supabase-kong:8000/storage/v1/object/public/shapes";
    const INTERNAL =
      "http://supabase-kong:8000/storage/v1/object/public/shapes/";
    const fetchImpl = serve({
      [`${INTERNAL}manifest.json`]: MANIFEST,
      [`${INTERNAL}${V}/county-06075.json`]: COUNTY,
    });

    expect(await fetchCountyShapes("06075", { fetchImpl })).toEqual(COUNTY);
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      `${INTERNAL}manifest.json`,
      `${INTERNAL}${V}/county-06075.json`,
    ]);
  });
});

describe("fetchRegionCountyShapes (#1498)", () => {
  it("reads the county layer in the region frame", async () => {
    expect(await fetchRegionCountyShapes({ fetchImpl: published() })).toEqual(
      REGION,
    );
  });

  it("is null when the read fails, so the browser can try", async () => {
    expect(await fetchRegionCountyShapes({ fetchImpl: serve({}) })).toBeNull();
  });
});

describe("fetchCountyCardUrl (#1113)", () => {
  const withCards = (cards: unknown) =>
    serve({ [`${BASE}manifest.json`]: { ...MANIFEST, cards } });

  it("gives the card's public URL from the manifest, without fetching the card", async () => {
    const fetchImpl = withCards({ "06075": `${V}/card-06075.png` });

    expect(await fetchCountyCardUrl("06075", { fetchImpl })).toBe(
      `${BASE}${V}/card-06075.png`,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("reads through the internal address but hands out the public one", async () => {
    process.env.SHAPES_INTERNAL_URL = "http://kong:8000/shapes/";
    const fetchImpl = serve({
      "http://kong:8000/shapes/manifest.json": {
        ...MANIFEST,
        cards: { "06075": `${V}/card-06075.png` },
      },
    });

    expect(await fetchCountyCardUrl("06075", { fetchImpl })).toBe(
      `${BASE}${V}/card-06075.png`,
    );
  });

  it.each([
    ["no cards", undefined],
    ["no card for the county", { "06097": `${V}/card-06097.png` }],
    ["a path that isn't a card", { "06075": `${V}/county-06075.json` }],
    ["another host", { "06075": "https://evil.example/card-06075.png" }],
    ["a climb out of the bucket", { "06075": `../${V}/card-06075.png` }],
  ])("is null with %s", async (_label, cards) => {
    expect(
      await fetchCountyCardUrl("06075", { fetchImpl: withCards(cards) }),
    ).toBeNull();
  });

  it("is null when the manifest can't be read", async () => {
    expect(
      await fetchCountyCardUrl("06075", { fetchImpl: serve({}) }),
    ).toBeNull();
  });

  it("never reads anything for a code that isn't a county", async () => {
    const fetchImpl = withCards({});
    expect(await fetchCountyCardUrl("../x", { fetchImpl })).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
