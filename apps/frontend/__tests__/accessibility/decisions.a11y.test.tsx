/**
 * WCAG 2.2 AA tests for the county's decisions (#1553): the money and ballot
 * rows, with the reader's moves in their own county and the visitor's line
 * in another, and the rows with only some figures loaded.
 */
import { render } from "@testing-library/react";
import { axe, toHaveNoViolations } from "jest-axe";
import "@/lib/i18n";
import { Decisions } from "@/components/region/county/Decisions";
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
];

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
        reader={{
          isHome: true,
          ownSeat: { id: "rep-3", name: "Chris Coursey" } as Representative,
          boardContacts: false,
          homeHref: null,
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
        }}
      />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});
