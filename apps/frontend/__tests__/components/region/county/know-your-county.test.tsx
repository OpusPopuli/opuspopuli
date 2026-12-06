import { fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import "@/lib/i18n";
import { KnowYourCounty } from "@/components/region/county/KnowYourCounty";
import type { CountyStatistic } from "@/lib/graphql/counties";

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
  stateValue: null,
  sourceName: "Example Survey",
  sourceUrl: "https://data.example.gov/survey",
  retrievedAt: "2026-12-05T00:00:00.000Z",
  ...more,
});

const FIGURES = [
  figure("unincorporated_share", 26.9, {
    sourceName: "Example Finance Department",
    vintage: "January 1, 2026",
    asOf: "2026-01-01",
  }),
  figure("median_household_income", 104_674, {
    unit: "usd",
    marginOfError: 2_030,
    stateValue: 99_122,
    sourceUrl: "https://api.census.gov/data/2024/acs/acs5?get=NAME",
  }),
  figure("rent_burden", 9.2, { marginOfError: 10.3, stateValue: 55.3 }),
  figure("total_spending", 1_569_097_870, {
    unit: "usd",
    vintage: "FY 2023–24",
    sourceName: "Example Controller",
  }),
];

/** Pretend the screen is wide or not. */
function screenIs(wide: boolean) {
  window.matchMedia = jest.fn().mockImplementation((query: string) => ({
    matches: wide,
    media: query,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  })) as unknown as typeof window.matchMedia;
}

describe("KnowYourCounty", () => {
  beforeEach(() => screenIs(true));

  it("shows each theme with figures as a card, with an h3, in order", () => {
    render(
      <KnowYourCounty
        statistics={FIGURES}
        countyName="Example County"
        countyFips="06001"
      />,
    );
    expect(
      screen.getByRole("heading", { level: 2, name: "Know your county" }),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
    ).toEqual(["Power", "Money", "People", "Housing"]);
  });

  it("gives each figure why it matters, the state's value, and its source", () => {
    render(
      <KnowYourCounty
        statistics={FIGURES}
        countyName="Example County"
        countyFips="06001"
      />,
    );
    const income = document.querySelector(
      '[data-metric="median_household_income"]',
    ) as HTMLElement;
    expect(
      within(income).getByText("median household income"),
    ).toBeInTheDocument();
    expect(within(income).getByText("$104,674")).toBeInTheDocument();
    expect(
      within(income).getByText(
        "Shapes what residents need from county services.",
      ),
    ).toBeInTheDocument();
    expect(within(income).getByText("California: $99,122")).toBeInTheDocument();
    expect(within(income).getByRole("link")).toHaveAttribute(
      "href",
      "https://api.census.gov/data/2024/acs/acs5?get=NAME",
    );
    expect(within(income).getByText(/2020–2024 survey/)).toBeInTheDocument();
  });

  it("shows a margin of error only where it changes what a figure says", () => {
    render(
      <KnowYourCounty
        statistics={FIGURES}
        countyName="Example County"
        countyFips="06001"
      />,
    );
    const burden = document.querySelector(
      '[data-metric="rent_burden"]',
    ) as HTMLElement;
    expect(within(burden).getByText("± 10.3%")).toBeInTheDocument();
    const income = document.querySelector(
      '[data-metric="median_household_income"]',
    ) as HTMLElement;
    expect(within(income).queryByText(/±/)).not.toBeInTheDocument();
  });

  it("names the fiscal year beside the county's spending", () => {
    render(
      <KnowYourCounty
        statistics={FIGURES}
        countyName="Example County"
        countyFips="06001"
      />,
    );
    expect(
      screen.getByText("spent by the county, FY 2023–24"),
    ).toBeInTheDocument();
    expect(screen.getByText("$1.57B")).toBeInTheDocument();
  });

  it("carries the Census API's notice only where its figures are shown", () => {
    const { rerender } = render(
      <KnowYourCounty
        statistics={FIGURES}
        countyName="Example County"
        countyFips="06001"
      />,
    );
    expect(
      screen.getByText(/uses the Census Bureau Data API/),
    ).toBeInTheDocument();
    rerender(
      <KnowYourCounty
        statistics={[FIGURES[0]]}
        countyName="Example County"
        countyFips="06001"
      />,
    );
    expect(
      screen.queryByText(/uses the Census Bureau Data API/),
    ).not.toBeInTheDocument();
  });

  it("renders nothing for a county with no figures in any theme", () => {
    const { container } = render(
      <KnowYourCounty
        statistics={[figure("population", 1000)]}
        countyName="Example County"
        countyFips="06001"
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("says when the figures couldn't be read, rather than showing none", () => {
    render(
      <KnowYourCounty
        statistics={[]}
        countyName="Example County"
        countyFips="06001"
        failed
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "This county's figures couldn't be loaded just now.",
    );
  });

  it("collapses each theme on a phone, a button in its h3, Power open first", () => {
    screenIs(false);
    render(
      <KnowYourCounty
        statistics={FIGURES}
        countyName="Example County"
        countyFips="06001"
      />,
    );
    const power = screen.getByRole("button", { name: "Power" });
    expect(power).toHaveAttribute("aria-expanded", "true");
    expect(power.closest("h3")).not.toBeNull();
    const money = screen.getByRole("button", { name: "Money" });
    expect(money).toHaveAttribute("aria-expanded", "false");
    const panel = document.getElementById(
      money.getAttribute("aria-controls") as string,
    );
    expect(panel).not.toBeVisible();
    fireEvent.click(money);
    expect(money).toHaveAttribute("aria-expanded", "true");
    expect(panel).toBeVisible();
  });

  it("names the state from the county's code, and leaves the comparison out where it can't", () => {
    const { rerender } = render(
      <KnowYourCounty
        statistics={FIGURES}
        countyName="Example County"
        countyFips="06001"
      />,
    );
    expect(screen.getByText("California: $99,122")).toBeInTheDocument();
    rerender(
      <KnowYourCounty
        statistics={FIGURES}
        countyName="Example County"
        countyFips="98001"
      />,
    );
    expect(screen.queryByText(/: \$99,122/)).not.toBeInTheDocument();
  });

  it("gives the date each figure was retrieved", () => {
    render(
      <KnowYourCounty
        statistics={FIGURES}
        countyName="Example County"
        countyFips="06001"
      />,
    );
    const income = document.querySelector(
      '[data-metric="median_household_income"]',
    ) as HTMLElement;
    expect(
      within(income).getByText(/2020–2024 survey, retrieved/),
    ).toBeInTheDocument();
  });

  it("writes figures in Spanish for a Spanish reader", async () => {
    const i18n = (await import("@/lib/i18n")).default;
    await i18n.changeLanguage("es");
    try {
      render(
        <KnowYourCounty
          statistics={FIGURES}
          countyName="Condado de Ejemplo"
          countyFips="06001"
        />,
      );
      expect(
        screen.getByRole("heading", { level: 2, name: "Conoce tu condado" }),
      ).toBeInTheDocument();
      expect(
        screen.getByText("vive fuera de cualquier ciudad"),
      ).toBeInTheDocument();
    } finally {
      await i18n.changeLanguage("en");
    }
  });
});
