import { fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import "@/lib/i18n";
import { KnowYourCounty } from "@/components/region/county/KnowYourCounty";
import type { CountyStatistic } from "@/lib/graphql/counties";
import type { CivicActivity } from "@/lib/region/county-themes";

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

describe("KnowYourCounty: civic activity (#1490)", () => {
  beforeEach(() => screenIs(true));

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
          { id: "example-2026-11-03-a", title: "Measure A" },
          { id: "example-2026-11-03-b", title: "Measure B" },
        ],
      },
      {
        electionDate: "2026-06-02T00:00:00.000Z",
        measures: [{ id: "example-2026-06-02-c", title: "Measure C" }],
      },
    ],
  };

  function show(
    more: Partial<Parameters<typeof KnowYourCounty>[0]> = {},
  ): HTMLElement {
    render(
      <KnowYourCounty
        statistics={FIGURES}
        countyName="Example County"
        countyFips="06001"
        activity={ACTIVITY}
        {...more}
      />,
    );
    return document.querySelector('[data-theme="civic"]') as HTMLElement;
  }

  it("comes last, after the figures' themes", () => {
    show();
    expect(
      screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
    ).toEqual(["Power", "Money", "People", "Housing", "Civic activity"]);
  });

  it("counts the meetings held, citing the record and when it was read", () => {
    const meetings = within(show()).getByText(
      "board meetings in the last 12 months",
    ).parentElement as HTMLElement;
    expect(within(meetings).getByText("48")).toBeInTheDocument();
    expect(
      within(meetings).getByText(
        "Where the county's decisions are made, in the open.",
      ),
    ).toBeInTheDocument();
    expect(
      within(meetings).getByRole("link", { name: /Meeting record/ }),
    ).toHaveAttribute("href", "https://meetings.example.gov/events");
    expect(
      within(meetings).getByText(/retrieved Dec 5, 2026/),
    ).toBeInTheDocument();
  });

  it("totals the measures, then lists each ballot's, linked to their pages", () => {
    const measures = within(show()).getByText(
      "measures on the county's recent ballots",
    ).parentElement as HTMLElement;
    expect(within(measures).getByText("3")).toBeInTheDocument();
    expect(
      within(measures).getByText("Nov 3, 2026, 2 measures"),
    ).toBeInTheDocument();
    expect(
      within(measures).getByText("Jun 2, 2026, 1 measure"),
    ).toBeInTheDocument();
    expect(
      within(measures).getByRole("link", { name: "Measure C" }),
    ).toHaveAttribute("href", "/region/propositions/example-2026-06-02-c");
  });

  it("counts one board meeting in the singular", () => {
    const civic = show({
      activity: {
        ...ACTIVITY,
        meetings: {
          ...(ACTIVITY.meetings as NonNullable<CivicActivity["meetings"]>),
          count: 1,
        },
      },
    });
    expect(
      within(civic).getByText("board meeting in the last 12 months"),
    ).toBeInTheDocument();
  });

  it("shows only what's in the record", () => {
    const civic = show({ activity: { ...ACTIVITY, ballots: [] } });
    expect(within(civic).getByText("48")).toBeInTheDocument();
    expect(
      within(civic).queryByText(/measures on the county/),
    ).not.toBeInTheDocument();
  });

  it("makes the section for a county with no other figures", () => {
    show({ statistics: [] });
    expect(
      screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
    ).toEqual(["Civic activity"]);
    expect(
      screen.queryByText(/Census Bureau Data API/),
    ).not.toBeInTheDocument();
  });

  it("stands when the figures couldn't be read", () => {
    const civic = show({ failed: true });
    expect(
      screen.getByText("This county's figures couldn't be loaded just now."),
    ).toBeInTheDocument();
    expect(within(civic).getByText("48")).toBeInTheDocument();
    expect(
      screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
    ).toEqual(["Civic activity"]);
  });

  it("says in its theme when it couldn't be read, and the figures stand", () => {
    const civic = show({ activity: null, activityFailed: true });
    expect(within(civic).getByRole("status")).toHaveTextContent(
      "This county's meetings and measures couldn't be loaded just now.",
    );
    expect(screen.getByRole("heading", { name: "Power" })).toBeInTheDocument();
  });

  it("is a collapsed disclosure on a phone", () => {
    screenIs(false);
    show();
    const civic = screen.getByRole("button", { name: "Civic activity" });
    expect(civic).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(civic);
    expect(civic).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Measure A")).toBeVisible();
  });

  it("is in Spanish for a Spanish reader", async () => {
    const i18n = (await import("@/lib/i18n")).default;
    await i18n.changeLanguage("es");
    try {
      const civic = show();
      expect(
        within(civic).getByRole("heading", { name: "Actividad cívica" }),
      ).toBeInTheDocument();
      expect(
        within(civic).getByText(
          "reuniones de la junta en los últimos 12 meses",
        ),
      ).toBeInTheDocument();
      expect(
        within(civic).getByText("medidas en las boletas recientes del condado"),
      ).toBeInTheDocument();
    } finally {
      await i18n.changeLanguage("en");
    }
  });
});

describe("KnowYourCounty: the largest spending area (#1536)", () => {
  beforeEach(() => screenIs(true));

  const AREAS = [
    ["spending_general_government", 225_070_193],
    ["spending_public_protection", 1_204_775_005],
    ["spending_public_ways", 78_589_957],
    ["spending_health_sanitation", 1_164_478_838],
    ["spending_public_assistance", 1_001_595_013],
    ["spending_education", 40_290_102],
    ["spending_recreation_culture", 1_060_809],
    ["spending_debt_service", 126_971_022],
    // Alameda's, FY 2023–24, with the Controller's total for the county.
    ["total_spending", 4_244_700_272],
  ].map(([metric, value]) =>
    figure(metric as string, value as number, {
      unit: "usd",
      vintage: "FY 2023–24",
      asOf: "2024-06-30",
      sourceName: "Example Controller",
      sourceUrl: "https://controller.example.gov/expenditures.csv",
    }),
  );

  const largest = () =>
    document.querySelector(
      '[data-metric="largest_spending_area"]',
    ) as HTMLElement;

  it("names it, with what was spent on it, its share of the total, the close runner-up and the fiscal year", () => {
    render(
      <KnowYourCounty
        statistics={AREAS}
        countyName="Example County"
        countyFips="06001"
      />,
    );
    const block = within(largest());
    expect(
      block.getByText("largest area of spending, FY 2023–24"),
    ).toBeInTheDocument();
    expect(block.getByText("Public safety and justice")).toBeInTheDocument();
    // $1,204,775,005 of $4,244,700,272.
    expect(
      block.getByText("$1.2B, 28.4% of all the county's spending"),
    ).toBeInTheDocument();
    // Health is 3.3% behind it.
    expect(
      block.getByText("Close behind: Health and sanitation, $1.16B"),
    ).toBeInTheDocument();
    expect(
      block.getByRole("link", { name: /Example Controller/ }),
    ).toHaveAttribute(
      "href",
      "https://controller.example.gov/expenditures.csv",
    );
    // The areas aren't figures of their own.
    expect(
      document.querySelector('[data-metric="spending_public_protection"]'),
    ).toBeNull();
  });

  it("names it in Spanish for a Spanish reader", async () => {
    const i18n = (await import("@/lib/i18n")).default;
    await i18n.changeLanguage("es");
    try {
      render(
        <KnowYourCounty
          statistics={AREAS}
          countyName="Example County"
          countyFips="06001"
        />,
      );
      const block = within(largest());
      expect(
        block.getByText("Seguridad pública y justicia"),
      ).toBeInTheDocument();
      expect(
        block.getByText(/el 28.4% de todo el gasto del condado/),
      ).toBeInTheDocument();
      expect(
        block.getByText(/^Muy cerca: Salud y saneamiento/),
      ).toBeInTheDocument();
    } finally {
      await i18n.changeLanguage("en");
    }
  });
});
