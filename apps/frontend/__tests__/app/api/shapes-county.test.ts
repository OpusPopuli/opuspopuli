/**
 * @jest-environment node
 *
 * The browser's route to a county's drawing (#1498): the county arrives in
 * the body, is checked, and never reaches a log or a shared cache.
 */
const fetchCountyShapes = jest.fn();
jest.mock("@/lib/server/shapes", () => ({
  fetchCountyShapes: (fips: string) => fetchCountyShapes(fips),
}));

import { POST } from "@/app/api/shapes/county/route";

const post = (body: string) =>
  POST(
    new Request("http://localhost/api/shapes/county", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    }),
  );

beforeEach(() => fetchCountyShapes.mockReset());

describe("POST /api/shapes/county (#1498)", () => {
  it("answers with the county's drawing, uncached", async () => {
    fetchCountyShapes.mockResolvedValue({ fips: "06075" });

    const res = await post(JSON.stringify({ fips: "06075" }));

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ fips: "06075" });
    expect(fetchCountyShapes).toHaveBeenCalledWith("06075");
  });

  it("is a 404 for a county with nothing published", async () => {
    fetchCountyShapes.mockResolvedValue(null);
    const res = await post(JSON.stringify({ fips: "06097" }));
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it.each([
    ["not JSON", "fips=06075"],
    ["no fips", "{}"],
    ["a number", JSON.stringify({ fips: 6075 })],
    ["not a county code", JSON.stringify({ fips: "../x" })],
  ])("refuses %s without reading anything", async (_label, body) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(fetchCountyShapes).not.toHaveBeenCalled();
  });

  it("never logs the county it was asked for", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map(
      (m) => jest.spyOn(console, m).mockImplementation(() => {}),
    );
    fetchCountyShapes.mockResolvedValue({ fips: "06075" });

    await post(JSON.stringify({ fips: "06075" }));

    for (const spy of spies) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain("06075");
      spy.mockRestore();
    }
  });
});
