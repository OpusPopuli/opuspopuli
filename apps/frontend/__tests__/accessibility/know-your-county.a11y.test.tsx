/**
 * WCAG 2.2 AA tests for "Know your county" (#1490): the themes as cards on a
 * wide screen, and as collapsed sections on a phone, opened and closed,
 * Civic activity's meetings and measure links among them.
 */
import { fireEvent, render } from "@testing-library/react";
import { axe, toHaveNoViolations } from "jest-axe";
import "@/lib/i18n";
import { KnowYourCounty } from "@/components/region/county/KnowYourCounty";
import type { CountyStatistic } from "@/lib/graphql/counties";
import type { CivicActivity } from "@/lib/region/county-themes";

expect.extend(toHaveNoViolations);

const figure = (
  metric: string,
  value: number,
  more: Partial<CountyStatistic> = {},
): CountyStatistic => ({
  metric,
  value,
  marginOfError: null,
  unit: "percent",
  vintage: "2020–2024 survey",
  asOf: "2024-12-31",
  stateValue: 50,
  sourceName: "Example Survey",
  sourceUrl: "https://api.census.gov/data/2024/acs/acs5?get=NAME",
  retrievedAt: "2026-12-05T00:00:00.000Z",
  ...more,
});

const FIGURES = [
  figure("unincorporated_share", 26.9, { stateValue: null }),
  figure("turnout_registered", 54.55, { stateValue: null }),
  figure("spending_per_resident", 3282, { unit: "usd", stateValue: null }),
  // The eight spending areas, which show as the largest of them (#1536).
  ...[
    "spending_general_government",
    "spending_public_protection",
    "spending_public_ways",
    "spending_health_sanitation",
    "spending_public_assistance",
    "spending_education",
    "spending_recreation_culture",
    "spending_debt_service",
  ].map((metric, i) =>
    figure(metric, (i + 1) * 1_000_000, { unit: "usd", stateValue: null }),
  ),
  figure("median_age", 42.9, { unit: "years", marginOfError: 0.2 }),
  figure("rent_burden", 9.2, { marginOfError: 10.3 }),
];

const ACTIVITY: CivicActivity = {
  meetings: {
    count: 48,
    sourceUrl: "https://meetings.example.gov/events",
    retrievedAt: "2026-12-05T00:00:00.000Z",
  },
  ballots: [
    {
      electionDate: "2026-11-03T00:00:00.000Z",
      measures: [
        { id: "example-a", title: "Measure A" },
        { id: "example-b", title: "Measure B" },
      ],
    },
  ],
};

function screenIs(wide: boolean) {
  window.matchMedia = jest.fn().mockImplementation((query: string) => ({
    matches: wide,
    media: query,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  })) as unknown as typeof window.matchMedia;
}

describe("KnowYourCounty accessibility", () => {
  it("has no violations as cards on a wide screen", async () => {
    screenIs(true);
    const { container } = render(
      <main>
        <KnowYourCounty
          statistics={FIGURES}
          countyName="Example County"
          countyFips="06001"
          activity={ACTIVITY}
        />
      </main>,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it("has no violations as collapsed sections on a phone, closed and open", async () => {
    screenIs(false);
    const { container } = render(
      <main>
        <KnowYourCounty
          statistics={FIGURES}
          countyName="Example County"
          countyFips="06001"
          activity={ACTIVITY}
        />
      </main>,
    );
    expect(await axe(container)).toHaveNoViolations();
    for (const button of container.querySelectorAll(
      "button[aria-expanded='false']",
    )) {
      fireEvent.click(button);
    }
    expect(await axe(container)).toHaveNoViolations();
  });

  it("has no violations when the figures couldn't be read", async () => {
    const { container } = render(
      <main>
        <KnowYourCounty
          statistics={[]}
          countyName="Example County"
          countyFips="06001"
          failed
        />
      </main>,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it("has no violations when only the meetings and measures couldn't be read", async () => {
    screenIs(true);
    const { container } = render(
      <main>
        <KnowYourCounty
          statistics={FIGURES}
          countyName="Example County"
          countyFips="06001"
          activityFailed
        />
      </main>,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});
