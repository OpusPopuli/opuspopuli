import type {
  CountyActivityData,
  CountyStatistic,
} from "@/lib/graphql/counties";
import {
  activitySince,
  civicActivityOf,
  comparable,
  fromCensusApi,
  listOf,
  marginWorthShowing,
} from "@/lib/region/county-figures";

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

describe("listOf (#1553)", () => {
  const rowKeys = (stats: CountyStatistic[]) =>
    listOf(stats).map((row) =>
      row.kind === "figure" ? row.figure.metric : `(${row.kind})`,
    );

  it("lists the loaded figures in the decisions' order, with the worked-out rows in place", () => {
    expect(
      rowKeys([
        figure("median_age", 40),
        figure("total_spending", 1_000, { unit: "usd" }),
        figure("population", 1000, { unit: "people" }),
        figure("turnout_registered", 54.55),
        figure("rent_burden", 55),
      ]),
    ).toEqual([
      "population",
      "(perSeat)",
      "turnout_registered",
      "(signatures)",
      "total_spending",
      "rent_burden",
      "median_age",
    ]);
  });

  it("keeps the worked-out rows' places without the figures before them", () => {
    expect(rowKeys([])).toEqual(["(perSeat)", "(signatures)"]);
  });

  it("doesn't guess at a metric it doesn't know", () => {
    expect(rowKeys([figure("something_new", 1)])).toEqual([
      "(perSeat)",
      "(signatures)",
    ]);
  });

  it("writes each figure its own way", () => {
    const row = listOf([
      figure("median_gross_rent", 2158, { unit: "usd" }),
    ]).find((r) => r.kind === "figure");
    expect(row).toMatchObject({
      kind: "figure",
      figure: { metric: "median_gross_rent", format: "usd" },
    });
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
