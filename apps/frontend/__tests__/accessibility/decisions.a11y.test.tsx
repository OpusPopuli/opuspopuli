/**
 * WCAG 2.2 AA tests for the county's decisions (#1553): every row, with the
 * reader's moves in their own county and the visitor's line in another, the
 * rows with only some figures loaded, and the list of every figure.
 */
import { render } from "@testing-library/react";
import { axe, toHaveNoViolations } from "jest-axe";
import "@/lib/i18n";
import { Decisions } from "@/components/region/county/Decisions";
import { EveryFigure } from "@/components/region/county/EveryFigure";
import type { CountyStatistic, CountyThreshold } from "@/lib/graphql/counties";
import type { Representative } from "@/lib/graphql/region";

expect.extend(toHaveNoViolations);

const figure = (
  metric: string,
  value: number,
  more: Partial<CountyStatistic> = {},
): CountyStatistic => ({
  metric,
  value,
  marginOfError: null,
  unit: "usd",
  vintage: "FY 2023–24",
  asOf: "2024-06-30",
  stateValue: null,
  sourceName: "Example Controller",
  sourceUrl: "https://controller.example.gov/data.csv",
  retrievedAt: "2026-12-06T00:00:00.000Z",
  ...more,
});

const ELECTION = {
  vintage: "June 2, 2026 primary",
  unit: "people",
  sourceName: "Example Secretary of State",
  sourceUrl: "https://sos.example.gov/sov.xlsx",
};

const FIGURES: CountyStatistic[] = [
  figure("total_spending", 1_569_097_870),
  figure("spending_per_resident", 3282),
  figure("spending_public_protection", 422_976_499),
  figure("spending_public_assistance", 291_489_737),
  figure("spending_health_sanitation", 264_020_768),
  figure("spending_general_government", 162_634_559),
  figure("spending_public_ways", 98_563_459),
  figure("spending_recreation_culture", 93_982_586),
  figure("spending_debt_service", 28_737_587),
  figure("spending_education", 1_249_497),
  figure("registered_voters", 320_619, ELECTION),
  figure("ballots_cast", 174_913, ELECTION),
  ...(
    [
      ["renter_share", 37.4, "percent", null],
      ["rent_burden", 54.8, "percent", null],
      ["median_gross_rent", 2158, "usd", 2036],
      ["language_other_than_english", 27, "percent", 44.4],
      ["poverty_rate", 8.9, "percent", 12],
      ["median_age", 42.9, "years", 37.9],
      ["median_household_income", 104_674, "usd", 99_122],
    ] as const
  ).map(([metric, value, unit, stateValue]) =>
    figure(metric, value, {
      unit,
      stateValue,
      vintage: "2020–2024 ACS 5-year",
      sourceName: "Example Census",
      sourceUrl: "https://census.example.gov/acs",
    }),
  ),
  figure("unincorporated_share", 26.9, {
    unit: "percent",
    vintage: "January 1, 2026",
  }),
  figure("unincorporated_population", 130_309, {
    unit: "people",
    vintage: "January 1, 2026",
  }),
];

const ACTIVITY = {
  meetings: {
    count: 48,
    sourceUrl: "https://meetings.example.gov/events",
    retrievedAt: "2026-12-05T00:00:00.000Z",
  },
  ballots: [
    {
      electionDate: "2026-06-02T00:00:00.000Z",
      measures: [{ id: "m-a", title: "Measure A" }],
    },
  ],
};

const COUNTY = {
  fips: "06097",
  name: "Sonoma",
  signaturesRequired: 19_746,
  sourceUrl: "https://sos.example.gov/results",
  retrievedAt: "2026-12-02T00:00:00.000Z",
  legalBasis: {
    citation: "Example Elections Code §9118",
    url: "https://law.example.gov/9118",
  },
} as CountyThreshold;

describe("Decisions accessibility (#1553)", () => {
  it("has no violations in the reader's own county, with their seat", async () => {
    const { container } = render(
      <Decisions
        county={COUNTY}
        statistics={FIGURES}
        seatCount={5}
        activity={ACTIVITY}
        reader={{
          isHome: true,
          ownSeat: { id: "rep-3", name: "Member Three" } as Representative,
          boardContacts: false,
          homeHref: null,
          commentOnPage: true,
        }}
      />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it("has no violations for a visitor, with a saved copy noted", async () => {
    const { container } = render(
      <Decisions
        county={COUNTY}
        statistics={FIGURES}
        thresholdsSaved
        reader={{
          isHome: false,
          ownSeat: null,
          boardContacts: false,
          homeHref: null,
          commentOnPage: false,
        }}
      />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it("has no violations with only the signatures loaded", async () => {
    const { container } = render(
      <Decisions
        county={COUNTY}
        statistics={[]}
        reader={{
          isHome: true,
          ownSeat: null,
          boardContacts: true,
          homeHref: null,
          commentOnPage: false,
        }}
      />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it("has no violations in the list of every figure", async () => {
    const { container } = render(
      <EveryFigure
        county={{
          ...COUNTY,
          population: 484_022,
          populationSource: "https://finance.example.gov/e1.xlsx",
        }}
        statistics={FIGURES}
        seatCount={5}
        activity={ACTIVITY}
        activityFailed
      />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});
