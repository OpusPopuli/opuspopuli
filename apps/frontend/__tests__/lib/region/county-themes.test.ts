import type {
  CountyActivityData,
  CountyStatistic,
} from "@/lib/graphql/counties";
import {
  activitySince,
  civicActivityOf,
  comparable,
  fromCensusApi,
  largestSpendingArea,
  marginWorthShowing,
  SPENDING_AREAS,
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

describe("largestSpendingArea (#1536)", () => {
  /** Every area, at the amounts given by name, the rest at 1. */
  const areas = (
    amounts: Partial<Record<string, number>>,
    more: Partial<CountyStatistic> = {},
  ) =>
    SPENDING_AREAS.map((area) =>
      figure(area, amounts[area] ?? 1, {
        unit: "usd",
        vintage: "FY 2023–24",
        ...more,
      }),
    );

  const total = (value: number, vintage = "FY 2023–24") =>
    figure("total_spending", value, { unit: "usd", vintage });

  it("names the largest, with its share of the county's total spending", () => {
    const largest = largestSpendingArea([
      ...areas({
        spending_public_protection: 300,
        spending_health_sanitation: 494,
      }),
      total(1000),
    ]);
    expect(largest?.largest?.area).toBe("spending_health_sanitation");
    expect(largest?.statistic.value).toBe(494);
    // Of the total the theme shows above it, not of the areas' sum.
    expect(largest?.largest?.share).toBeCloseTo(0.494);
    expect(largest?.largest?.runnerUp).toBeNull();
  });

  it("gives no share without a total for the same year", () => {
    expect(
      largestSpendingArea([...areas({}), total(1000, "FY 2022–23")])?.largest
        ?.share,
    ).toBeNull();
    expect(largestSpendingArea(areas({}))?.largest?.share).toBeNull();
  });

  it("names the runner-up when it is within 5% of the largest", () => {
    const close = largestSpendingArea(
      areas({
        spending_public_assistance: 186,
        spending_public_protection: 184,
      }),
    );
    expect(close?.largest?.area).toBe("spending_public_assistance");
    expect(close?.largest?.runnerUp?.area).toBe("spending_public_protection");
    expect(close?.largest?.runnerUp?.statistic.value).toBe(184);
    const clear = largestSpendingArea(
      areas({
        spending_public_assistance: 186,
        spending_public_protection: 170,
      }),
    );
    expect(clear?.largest?.runnerUp).toBeNull();
  });

  it("is in the money theme, after spending per resident, and the areas aren't shown one by one", () => {
    const themes = themesOf([
      ...areas({ spending_public_protection: 9 }),
      figure("spending_per_resident", 2585, { unit: "usd" }),
      figure("total_spending", 4_244_700_272, { unit: "usd" }),
    ]);
    expect(themes.map((t) => t.theme)).toEqual(["money"]);
    expect(themes[0].figures.map((f) => f.metric)).toEqual([
      "total_spending",
      "spending_per_resident",
      "largest_spending_area",
    ]);
  });

  it("names none when an area is missing, which might have been the largest", () => {
    expect(
      largestSpendingArea(
        areas({}).filter((s) => s.metric !== "spending_education"),
      ),
    ).toBeNull();
    expect(themesOf(areas({}).slice(1))).toEqual([]);
  });

  it("names none when the areas are from different years", () => {
    const mixed = areas({});
    mixed[0] = { ...mixed[0], vintage: "FY 2022–23" };
    expect(largestSpendingArea(mixed)).toBeNull();
  });

  it("names none when nothing was spent", () => {
    expect(
      largestSpendingArea(
        SPENDING_AREAS.map((area) => figure(area, 0, { unit: "usd" })),
      ),
    ).toBeNull();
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

describe("civicActivityOf (#1490)", () => {
  const NOW = new Date("2026-12-06T19:00:00Z");
  const meetings = {
    count: 48,
    sourceUrl: "https://meetings.example.gov/events",
    retrievedAt: "2026-12-05T00:00:00.000Z",
  };
  const ballot = (electionDate: string, ...ids: string[]) => ({
    electionDate,
    measures: ids.map((id) => ({ id, title: `Measure ${id}` })),
  });
  const activity = (
    more: Partial<CountyActivityData> = {},
  ): CountyActivityData => ({
    meetingsCount: meetings,
    countyMeasures: {
      loaded: true,
      elections: [ballot("2026-11-03T00:00:00.000Z", "a", "b")],
    },
    ...more,
  });

  it("gives the meetings and the ballots with measures", () => {
    expect(civicActivityOf(activity(), NOW)).toEqual({
      meetings,
      ballots: [ballot("2026-11-03T00:00:00.000Z", "a", "b")],
    });
  });

  it("leaves out a meetings count without a source to cite", () => {
    const answer = civicActivityOf(
      activity({ meetingsCount: { ...meetings, sourceUrl: null } }),
    );
    expect(answer?.meetings).toBeNull();
    expect(answer?.ballots).toHaveLength(1);
  });

  it("says nothing of measures that aren't in the record", () => {
    const answer = civicActivityOf(
      activity({ countyMeasures: { loaded: false, elections: [] } }),
    );
    expect(answer).toEqual({ meetings, ballots: [] });
  });

  it("leaves out a ballot without measures", () => {
    const answer = civicActivityOf(
      activity({
        countyMeasures: {
          loaded: true,
          elections: [ballot("2026-11-03T00:00:00.000Z")],
        },
      }),
    );
    expect(answer?.ballots).toEqual([]);
  });

  it("leaves out a count whose source can't be opened as a link", () => {
    for (const sourceUrl of [
      "http://meetings.example.gov/events",
      "javascript:void(0)",
    ]) {
      const answer = civicActivityOf(
        activity({ meetingsCount: { ...meetings, sourceUrl } }),
        NOW,
      );
      expect(answer?.meetings).toBeNull();
    }
  });

  it("shows the last two ballots held, never one still to come", () => {
    const answer = civicActivityOf(
      activity({
        countyMeasures: {
          loaded: true,
          elections: [
            ballot("2027-03-02T00:00:00.000Z", "next"),
            ballot("2026-12-06T00:00:00.000Z", "today"),
            ballot("2026-11-03T00:00:00.000Z", "a"),
            ballot("2026-06-02T00:00:00.000Z", "b"),
          ],
        },
      }),
      NOW,
    );
    expect(answer?.ballots.map((b) => b.measures[0].id)).toEqual(["a", "b"]);
  });

  it("is null with nothing to show, or no answer", () => {
    expect(
      civicActivityOf(
        activity({
          meetingsCount: null,
          countyMeasures: { loaded: true, elections: [] },
        }),
      ),
    ).toBeNull();
    expect(civicActivityOf(undefined)).toBeNull();
  });
});

describe("activitySince", () => {
  it("is a year before today, at UTC midnight", () => {
    expect(activitySince(new Date("2026-12-06T19:30:00Z"))).toBe(
      "2025-12-06T00:00:00.000Z",
    );
  });

  it("is the same all day", () => {
    expect(activitySince(new Date("2026-12-06T00:00:01Z"))).toBe(
      activitySince(new Date("2026-12-06T23:59:59Z")),
    );
  });

  it("rolls a leap day over to March 1", () => {
    expect(activitySince(new Date("2028-02-29T12:00:00Z"))).toBe(
      "2027-03-01T00:00:00.000Z",
    );
  });
});
