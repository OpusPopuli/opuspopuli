/**
 * WCAG 2.2 AA tests for "Know your county" (#1490): the themes as cards on a
 * wide screen, and as collapsed sections on a phone, opened and closed.
 */
import { fireEvent, render } from "@testing-library/react";
import { axe, toHaveNoViolations } from "jest-axe";
import "@/lib/i18n";
import { KnowYourCounty } from "@/components/region/county/KnowYourCounty";
import type { CountyStatistic } from "@/lib/graphql/counties";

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
  figure("median_age", 42.9, { unit: "years", marginOfError: 0.2 }),
  figure("rent_burden", 9.2, { marginOfError: 10.3 }),
];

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
});
