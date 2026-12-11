/**
 * Where a county sits on the landing map's ramp (#1498, #1576).
 */
import {
  MAP_MODES,
  STATISTIC_MODES,
  boundsOf,
  isStatisticMode,
  rampPosition,
} from "@/lib/region/map-layers";

describe("rampPosition", () => {
  const bounds = { min: 62, max: 238923 };

  it("uses a log scale where values span orders of magnitude", () => {
    // Linear over four orders of magnitude puts Alpine and Nevada within 2% of
    // each other — 55 of 58 counties render as the same colour.
    expect(rampPosition(62, "log", bounds)).toBeCloseTo(0, 2);
    expect(rampPosition(238923, "log", bounds)).toBeCloseTo(1, 2);
    const nevada = rampPosition(5074, "log", bounds)!;
    expect(nevada).toBeGreaterThan(0.4);
    expect(nevada).toBeLessThan(0.8);
  });

  it("is linear where the values sit in a band", () => {
    const share = { min: 0.0328, max: 0.0698 };
    expect(rampPosition(0.0328, "linear", share)).toBeCloseTo(0, 5);
    expect(rampPosition(0.0698, "linear", share)).toBeCloseTo(1, 5);
  });

  it("returns null for a county with no figure, never 'lowest'", () => {
    expect(rampPosition(null, "linear", { min: 0, max: 1 })).toBeNull();
    expect(rampPosition(undefined, "log", { min: 0, max: 1 })).toBeNull();
  });

  it("centres the ramp when every county is identical", () => {
    expect(rampPosition(62, "log", { min: 62, max: 62 })).toBe(0.5);
  });

  it("puts a zero at the bottom of a log ramp, not off it", () => {
    // A county with no residents outside its cities.
    expect(rampPosition(0, "log", { min: 0, max: 100 })).toBe(0);
  });

  it("spreads spending by order, so two outliers don't wash out the rest", () => {
    // $2,039 to $23,178 per resident; the median county is $3,358.
    const spending = boundsOf([2039, 2906, 3358, 4233, 12730, 23178]);
    expect(STATISTIC_MODES.spending.scale).toBe("rank");
    expect(rampPosition(2039, "rank", spending)).toBe(0);
    expect(rampPosition(3358, "rank", spending)).toBeCloseTo(0.4, 5);
    expect(rampPosition(23178, "rank", spending)).toBe(1);
    // Linear would put the median at 6%.
    expect(rampPosition(3358, "linear", spending)!).toBeLessThan(0.07);
  });

  it("gives tied counties one place on a ramp by order", () => {
    const tied = boundsOf([10, 20, 20, 30]);
    expect(rampPosition(20, "rank", tied)).toBeCloseTo(1 / 3, 5);
  });
});

describe("boundsOf", () => {
  it("is the smallest and largest value", () => {
    expect(boundsOf([45, 27, 61])).toMatchObject({ min: 27, max: 61 });
  });

  it("is 0..1 with no values", () => {
    expect(boundsOf([])).toMatchObject({ min: 0, max: 1 });
  });
});

describe("the map's modes", () => {
  it("offers the signature modes first, then each county figure", () => {
    expect(MAP_MODES).toEqual([
      "share",
      "people",
      "turnout",
      "unincorporated",
      "spending",
    ]);
    expect(MAP_MODES.filter(isStatisticMode)).toEqual(
      Object.keys(STATISTIC_MODES),
    );
  });
});
