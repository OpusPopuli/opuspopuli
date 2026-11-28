/**
 * @jest-environment node
 *
 * The county page's server read of its shape (#1498).
 */
import {
  fetchCountyShapes,
  fetchRegionCountyShapes,
} from "@/lib/server/shapes";

const ENDPOINT = "https://api.example.org/api";
const SHAPES = { fips: "06075", viewBox: [0, 0, 1000, 1052] };

function respond(body: unknown) {
  return jest.fn(() =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    ),
  );
}

describe("fetchCountyShapes (#1498)", () => {
  it("reads one county as an hour-long cacheable GET, on a short timeout", async () => {
    const fetchImpl = respond({ data: { countyShapes: SHAPES } });

    const result = await fetchCountyShapes("06075", {
      fetchImpl,
      endpoint: ENDPOINT,
    });

    expect(result).toEqual(SHAPES);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [
      string,
      { method: string; cf: { cacheTtl: number }; signal: AbortSignal },
    ];
    expect(init.method).toBe("GET");
    expect(init.cf.cacheTtl).toBe(3_600);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(new URL(url).searchParams.get("variables")).toBe(
      JSON.stringify({ fips: "06075" }),
    );
  });

  it.each([undefined, "", "6075", "060750", "06075x", "../x"])(
    "never sends %p, which names no county, to the gateway",
    async (fips) => {
      const fetchImpl = respond({ data: { countyShapes: SHAPES } });
      await expect(
        fetchCountyShapes(fips, { fetchImpl, endpoint: ENDPOINT }),
      ).resolves.toBeNull();
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );

  it("is null when the county has no shapes, or the read fails", async () => {
    await expect(
      fetchCountyShapes("06075", {
        fetchImpl: respond({ data: { countyShapes: null } }),
        endpoint: ENDPOINT,
      }),
    ).resolves.toBeNull();
    await expect(
      fetchCountyShapes("06075", {
        fetchImpl: respond({ errors: [{ message: "nope" }] }),
        endpoint: ENDPOINT,
      }),
    ).resolves.toBeNull();
  });
});

describe("fetchRegionCountyShapes (#1498)", () => {
  it("reads the county layer in the region frame, edge-cached", async () => {
    const region = { viewBox: [0, 0, 1000, 1100], shapes: [] };
    const fetchImpl = respond({ data: { regionShapes: region } });

    await expect(
      fetchRegionCountyShapes({ fetchImpl, endpoint: ENDPOINT }),
    ).resolves.toEqual(region);
    const [url] = fetchImpl.mock.calls[0] as unknown as [string];
    expect(new URL(url).searchParams.get("variables")).toBe(
      JSON.stringify({ types: ["COUNTY"] }),
    );
  });

  it("is null when the read fails, so the browser can try", async () => {
    await expect(
      fetchRegionCountyShapes({
        fetchImpl: jest.fn(() => Promise.reject(new Error("down"))),
        endpoint: ENDPOINT,
      }),
    ).resolves.toBeNull();
  });
});
