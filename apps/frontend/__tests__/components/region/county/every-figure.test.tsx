/**
 * Every figure, with its source (#1553, R8): the decision rows' numbers,
 * plain, each with where it came from and when, the worked-out ones with
 * how.
 */
import { render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import i18n from "@/lib/i18n";
import { EveryFigure } from "@/components/region/county/EveryFigure";
import type { CountyStatistic, CountyThreshold } from "@/lib/graphql/counties";

const figure = (
  metric: string,
  value: number,
  more: Partial<CountyStatistic> = {},
): CountyStatistic => ({
  metric,
  value,
  marginOfError: null,
  unit: "percent",
  vintage: "2020–2024 ACS 5-year",
  asOf: "2024-12-31",
  stateValue: null,
  sourceName: "Example Census",
  sourceUrl: "https://census.example.gov/acs",
  retrievedAt: "2026-12-05T00:00:00.000Z",
  ...more,
});

const CENSUS_API = "https://api.census.gov/data/2024/acs/acs5?get=NAME";

const COUNTY = {
  fips: "06097",
  name: "Sonoma",
  signaturesRequired: 19_746,
  population: 484_022,
  populationSource: "https://finance.example.gov/e1.xlsx",
  populationAsOf: "2026-01-01",
  sourceUrl: "https://sos.example.gov/results",
  retrievedAt: "2026-12-02T00:00:00.000Z",
} as CountyThreshold;

const FIGURES: CountyStatistic[] = [
  figure("median_age", 42.9, { unit: "years", stateValue: 37.9 }),
  figure("population", 484_022, {
    unit: "people",
    vintage: "January 1, 2026",
    sourceName: "Example Finance Department",
  }),
  figure("total_spending", 1_569_097_870, {
    unit: "usd",
    vintage: "FY 2023–24",
    sourceName: "Example Controller",
  }),
  figure("spending_public_protection", 422_976_499, {
    unit: "usd",
    vintage: "FY 2023–24",
    sourceName: "Example Controller",
  }),
  figure("rent_burden", 9.2, { marginOfError: 10.3 }),
  figure("poverty_rate", 8.9, { marginOfError: 0.6, stateValue: 12 }),
];

const rows = () =>
  [
    ...screen
      .getByRole("region", { name: /./ })
      .querySelectorAll("[data-metric]"),
  ] as HTMLElement[];

const row = (metric: string) =>
  rows().find((el) => el.dataset.metric === metric) as HTMLElement;

describe("EveryFigure (#1553)", () => {
  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("lists every figure in the decisions' order, the worked-out ones in their places", () => {
    render(<EveryFigure county={COUNTY} statistics={FIGURES} seatCount={5} />);
    expect(rows().map((el) => el.dataset.metric)).toEqual([
      "population",
      "residents_per_seat",
      "signatures",
      "total_spending",
      "spending_public_protection",
      "rent_burden",
      "poverty_rate",
      "median_age",
    ]);
  });

  it("gives each its source and when it was read", () => {
    render(<EveryFigure county={COUNTY} statistics={FIGURES} seatCount={5} />);
    const age = row("median_age");
    expect(within(age).getByText("Median age")).toBeInTheDocument();
    expect(within(age).getByText("42.9")).toBeInTheDocument();
    expect(
      within(age).getByRole("link", { name: /Example Census/ }),
    ).toHaveAttribute("href", "https://census.example.gov/acs");
    expect(
      within(age).getByText(/2020–2024 ACS 5-year, retrieved/),
    ).toBeInTheDocument();
  });

  it("shows the state's where it says something, and a margin only where it changes the figure", () => {
    render(<EveryFigure county={COUNTY} statistics={FIGURES} seatCount={5} />);
    expect(
      within(row("poverty_rate")).getByText(/California: 12%/),
    ).toBeInTheDocument();
    expect(within(row("poverty_rate")).getByText("8.9%")).toBeInTheDocument();
    expect(
      within(row("rent_burden")).getByText("9.2% ± 10.3%"),
    ).toBeInTheDocument();
    // A total is only bigger statewide: no comparison beside it.
    expect(
      within(row("total_spending")).queryByText(/California/),
    ).not.toBeInTheDocument();
  });

  it("names each spending area", () => {
    render(<EveryFigure county={COUNTY} statistics={FIGURES} seatCount={5} />);
    expect(
      within(row("spending_public_protection")).getByText(
        "Spent on Public safety and justice",
      ),
    ).toBeInTheDocument();
  });

  it("says how residents per seat is worked out, and leaves it out without a roster", () => {
    const { unmount } = render(
      <EveryFigure county={COUNTY} statistics={FIGURES} seatCount={5} />,
    );
    const perSeat = row("residents_per_seat");
    expect(within(perSeat).getByText("96,804")).toBeInTheDocument();
    expect(
      within(perSeat).getByText(/Population divided by the board's 5 seats\./),
    ).toBeInTheDocument();
    unmount();
    render(<EveryFigure county={COUNTY} statistics={FIGURES} seatCount={0} />);
    expect(row("residents_per_seat")).toBeUndefined();
  });

  it("lists the signatures from the county's threshold", () => {
    render(<EveryFigure county={COUNTY} statistics={[]} seatCount={0} />);
    const signatures = row("signatures");
    expect(within(signatures).getByText("19,746")).toBeInTheDocument();
    expect(
      within(signatures).getByRole("link", { name: /Signature requirement/ }),
    ).toHaveAttribute("href", "https://sos.example.gov/results");
  });

  it("lists the meetings and measures, with their record", () => {
    render(
      <EveryFigure
        county={COUNTY}
        statistics={[]}
        seatCount={0}
        activity={{
          meetings: {
            count: 48,
            sourceUrl: "https://meetings.example.gov/events",
            retrievedAt: "2026-12-05T00:00:00.000Z",
          },
          ballots: [
            {
              electionDate: "2026-06-02T00:00:00.000Z",
              measures: [
                { id: "a", title: "Measure A" },
                { id: "b", title: "Measure B" },
              ],
            },
          ],
        }}
      />,
    );
    expect(within(row("meetings")).getByText("48")).toBeInTheDocument();
    expect(
      within(row("meetings")).getByRole("link", { name: /Meeting record/ }),
    ).toHaveAttribute("href", "https://meetings.example.gov/events");
    expect(within(row("measures")).getByText("2")).toBeInTheDocument();
  });

  it("says when the figures, or the meetings, couldn't be read", () => {
    render(
      <EveryFigure
        county={COUNTY}
        statistics={FIGURES}
        seatCount={5}
        failed
        activityFailed
      />,
    );
    expect(
      screen.getByText("This county's figures couldn't be loaded just now."),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "This county's meetings and measures couldn't be loaded just now.",
      ),
    ).toBeInTheDocument();
    expect(row("median_age")).toBeUndefined();
  });

  it("carries the Census API's notice only with its figures", () => {
    const { unmount } = render(
      <EveryFigure county={COUNTY} statistics={FIGURES} seatCount={5} />,
    );
    expect(
      screen.queryByText(/Census Bureau Data API/),
    ).not.toBeInTheDocument();
    unmount();
    render(
      <EveryFigure
        county={COUNTY}
        statistics={[figure("median_age", 42.9, { sourceUrl: CENSUS_API })]}
        seatCount={5}
      />,
    );
    expect(screen.getByText(/Census Bureau Data API/)).toBeInTheDocument();
  });

  it("reads in Spanish for a Spanish reader", async () => {
    await i18n.changeLanguage("es");
    render(<EveryFigure county={COUNTY} statistics={FIGURES} seatCount={5} />);
    expect(
      screen.getByRole("heading", { name: "Cada cifra, con su fuente" }),
    ).toBeInTheDocument();
    expect(
      within(row("median_age")).getByText("Edad mediana"),
    ).toBeInTheDocument();
  });
});
