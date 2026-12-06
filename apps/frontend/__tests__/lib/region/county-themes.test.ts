import type { CountyStatistic } from "@/lib/graphql/counties";
import {
  comparable,
  fromCensusApi,
  marginWorthShowing,
  themesOf,
} from "@/lib/region/county-themes";

const figure = (
  metric: string,
  value: number,
  more: Partial<CountyStatistic> = {},
): CountyStatistic => ({
  metric,
  value,
  marginOfError: null,
  unit: "percent",
  vintage: "2020–2024",
  asOf: "2024-12-31",
  stateValue: null,
  sourceName: "Example Survey",
  sourceUrl: "https://data.example.gov/survey",
  retrievedAt: "2026-12-05T00:00:00.000Z",
  ...more,
});

describe("themesOf", () => {
  it("groups figures into themes, in the design's order", () => {
    const themes = themesOf([
      figure("rent_burden", 55),
      figure("median_age", 40),
      figure("unincorporated_share", 27),
      figure("median_household_income", 100_000),
    ]);
    expect(themes.map((t) => t.theme)).toEqual(["power", "people", "housing"]);
    expect(themes[1].figures.map((f) => f.metric)).toEqual([
      "median_household_income",
      "median_age",
    ]);
  });

  it("leaves out a theme with no figures, and figures it doesn't show", () => {
    // Population feeds the leverage figures; a metric it doesn't know is
    // not guessed at.
    expect(
      themesOf([figure("population", 1000), figure("something_new", 1)]),
    ).toEqual([]);
  });
});

describe("marginWorthShowing", () => {
  it("shows a margin of a tenth of the figure or more", () => {
    expect(
      marginWorthShowing(figure("rent_burden", 9.2, { marginOfError: 10.3 })),
    ).toBe(true);
    expect(
      marginWorthShowing(figure("rent_burden", 50, { marginOfError: 5 })),
    ).toBe(true);
  });

  it("hides a small margin, and one the source didn't state", () => {
    expect(
      marginWorthShowing(figure("rent_burden", 57.6, { marginOfError: 0.4 })),
    ).toBe(false);
    expect(marginWorthShowing(figure("rent_burden", 57.6))).toBe(false);
  });
});

describe("fromCensusApi", () => {
  it("knows the Census Data API by its host", () => {
    expect(
      fromCensusApi(
        figure("x", 1, {
          sourceUrl: "https://api.census.gov/data/2024/acs/acs5?get=NAME",
        }),
      ),
    ).toBe(true);
    expect(fromCensusApi(figure("x", 1))).toBe(false);
    expect(fromCensusApi(figure("x", 1, { sourceUrl: "not a url" }))).toBe(
      false,
    );
  });
});

describe("comparable", () => {
  it("compares shares, medians and per-person figures with the state, not counts or totals", () => {
    expect(comparable("percent")).toBe(true);
    expect(comparable("usd")).toBe(true);
    expect(comparable("years")).toBe(true);
    expect(comparable("number")).toBe(false);
    expect(comparable("usdCompact")).toBe(false);
  });
});
