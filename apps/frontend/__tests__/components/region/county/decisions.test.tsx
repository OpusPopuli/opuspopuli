/**
 * The county page, decisions first (#1553, R8): each decision with its stake,
 * drawn from sourced figures alone, and the reader's move in their own
 * county.
 */
import { render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import i18n from "@/lib/i18n";
import {
  Decisions,
  type DecisionReader,
} from "@/components/region/county/Decisions";
import type { CountyStatistic, CountyThreshold } from "@/lib/graphql/counties";
import type { Representative } from "@/lib/graphql/region";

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

/** Sonoma County's figures, as synced on UAT. */
const SONOMA: CountyStatistic[] = [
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

const HOME: DecisionReader = {
  isHome: true,
  ownSeat: null,
  boardContacts: true,
  homeHref: null,
};

const SEAT = {
  id: "rep-3",
  name: "Chris Coursey",
} as Representative;

const decision = (name: string) =>
  screen
    .getByRole("heading", { level: 2, name })
    .closest("section") as HTMLElement;

describe("Decisions (#1553)", () => {
  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("puts where the money goes, then what goes on the ballot", () => {
    render(<Decisions county={COUNTY} statistics={SONOMA} reader={HOME} />);
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
    ).toEqual(["Where $1.57B goes", "What goes on the ballot"]);
  });

  it("splits every $100 the county spent by area, in words a screen reader reads", () => {
    render(<Decisions county={COUNTY} statistics={SONOMA} reader={HOME} />);
    const money = decision("Where $1.57B goes");
    const rows = within(within(money).getByTestId("money-shares"))
      .getAllByRole("listitem")
      .map((row) => row.textContent);
    expect(rows).toEqual([
      "Public safety and justice$27",
      "Public assistance$19",
      "Health and sanitation$17",
      "General government$10",
      "Roads and transportation$6",
      "Recreation and culture$6",
      "Debt payments$2",
      "Education$0",
      "Outside these areas$13",
    ]);
    expect(
      within(money).getByText(
        "That is $3,282 for every resident, in FY 2023–24.",
      ),
    ).toBeInTheDocument();
    expect(
      within(money).getByText(
        "Public safety and justice is the largest area, at $422.98M.",
      ),
    ).toBeInTheDocument();
  });

  it("shows its working beside the derived shares", () => {
    render(<Decisions county={COUNTY} statistics={SONOMA} reader={HOME} />);
    expect(
      within(decision("Where $1.57B goes")).getByText(
        "Each area's spending divided by the county's total of $1.57B, in whole dollars that add up to $100.",
      ),
    ).toBeInTheDocument();
    expect(
      within(decision("What goes on the ballot")).getByText(
        "The registered voters divided by the signatures needed, and the signatures as a share of the ballots cast.",
      ),
    ).toBeInTheDocument();
  });

  it("cites each figure's source once", () => {
    render(<Decisions county={COUNTY} statistics={SONOMA} reader={HOME} />);
    expect(
      within(decision("Where $1.57B goes")).getAllByRole("link", {
        name: /Example Controller/,
      }),
    ).toHaveLength(1);
  });

  it("names a source published as two tables once, linking both", () => {
    const twoTables = SONOMA.map((s) =>
      s.metric.startsWith("spending_") && s.metric !== "spending_per_resident"
        ? { ...s, sourceUrl: "https://controller.example.gov/by-area.csv" }
        : s,
    );
    render(<Decisions county={COUNTY} statistics={twoTables} reader={HOME} />);
    const money = decision("Where $1.57B goes");
    expect(
      within(money).getAllByRole("link", { name: /Example Controller/ }),
    ).toHaveLength(1);
    expect(
      within(money).getByRole("link", { name: /table 2/ }),
    ).toHaveAttribute("href", "https://controller.example.gov/by-area.csv");
  });

  it("gives no money decision without the county's spending: no source, no display", () => {
    render(
      <Decisions
        county={COUNTY}
        statistics={SONOMA.filter((s) => !s.metric.includes("spending"))}
        reader={HOME}
      />,
    );
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
    ).toEqual(["What goes on the ballot"]);
  });

  it("sets the signatures against the electorate, with the law and when", () => {
    render(<Decisions county={COUNTY} statistics={SONOMA} reader={HOME} />);
    const ballot = decision("What goes on the ballot");
    // The figure, and again in its bar.
    expect(within(ballot).getAllByText("19,746")).toHaveLength(2);
    expect(
      within(ballot).getByText(
        "That is one signature for every 16 registered voters, or about 11 for every 100 people who voted in the June 2, 2026 primary.",
      ),
    ).toBeInTheDocument();
    expect(
      within(ballot).getByRole("link", {
        name: "Example Elections Code §9118",
      }),
    ).toHaveAttribute("href", "https://law.example.gov/9118");
    const bars = within(within(ballot).getByTestId("electorate"))
      .getAllByRole("listitem")
      .map((li) => li.textContent);
    expect(bars).toEqual([
      "Registered voters320,619",
      "Voted, June 2, 2026 primary174,913",
      "Signatures needed19,746",
    ]);
  });

  it("is the signatures alone where the electorate's figures aren't loaded", () => {
    render(<Decisions county={COUNTY} statistics={[]} reader={HOME} />);
    const ballot = decision("What goes on the ballot");
    expect(within(ballot).getByText("19,746")).toBeInTheDocument();
    expect(within(ballot).queryByTestId("electorate")).not.toBeInTheDocument();
    expect(within(ballot).queryByText(/one signature/)).not.toBeInTheDocument();
  });

  it("asks the reader to write to their own supervisor when their seat is known", () => {
    render(
      <Decisions
        county={COUNTY}
        statistics={SONOMA}
        reader={{ ...HOME, ownSeat: SEAT }}
      />,
    );
    expect(
      within(decision("Where $1.57B goes")).getByRole("link", {
        name: "Write to Chris Coursey",
      }),
    ).toHaveAttribute("href", "/region/representatives/rep-3");
  });

  it("points to the board's contacts when no single seat is the reader's", () => {
    render(<Decisions county={COUNTY} statistics={SONOMA} reader={HOME} />);
    expect(
      within(decision("Where $1.57B goes")).getByRole("link", {
        name: "Contact the board",
      }),
    ).toHaveAttribute("href", "#county-act");
  });

  it("offers a petition scan, and says it needs an account", () => {
    render(<Decisions county={COUNTY} statistics={SONOMA} reader={HOME} />);
    const ballot = decision("What goes on the ballot");
    expect(
      within(ballot).getByRole("link", { name: "Scan a petition" }),
    ).toHaveAttribute("href", "/petition/capture");
    expect(
      within(ballot).getByText("A minute to scan, with an account"),
    ).toBeInTheDocument();
  });

  it("gives the money no move when there's no one on the page to write to (R4)", () => {
    render(
      <Decisions
        county={COUNTY}
        statistics={SONOMA}
        reader={{ ...HOME, boardContacts: false }}
      />,
    );
    const money = decision("Where $1.57B goes");
    expect(within(money).queryByText("Your move")).not.toBeInTheDocument();
    expect(
      within(money).queryByRole("link", { name: /Contact|Write/ }),
    ).toBeNull();
  });

  it("names a close runner-up beside the largest area", () => {
    const close = SONOMA.map((s) =>
      s.metric === "spending_public_assistance"
        ? { ...s, value: 410_000_000 }
        : s,
    );
    render(<Decisions county={COUNTY} statistics={close} reader={HOME} />);
    expect(
      screen.getByText(
        "Public assistance is close behind, at $410M. What counts toward each area is a definition, which could swap two this close.",
      ),
    ).toBeInTheDocument();
  });

  it("keeps the total and per resident when the split can't be drawn", () => {
    render(
      <Decisions
        county={COUNTY}
        statistics={SONOMA.filter((s) => s.metric !== "spending_education")}
        reader={HOME}
      />,
    );
    const money = decision("Where $1.57B goes");
    expect(
      within(money).getByText(
        "That is $3,282 for every resident, in FY 2023–24.",
      ),
    ).toBeInTheDocument();
    expect(within(money).queryByTestId("money-shares")).not.toBeInTheDocument();
  });

  it("keeps the moves with the reader's own county when they're visiting", () => {
    render(
      <Decisions
        county={COUNTY}
        statistics={SONOMA}
        reader={{
          isHome: false,
          ownSeat: null,
          boardContacts: false,
          homeHref: "/region/county/06001",
        }}
      />,
    );
    expect(screen.queryByText("Your move")).not.toBeInTheDocument();
    expect(screen.getAllByText("Is this your county?")).toHaveLength(2);
    expect(
      screen.getAllByRole("link", { name: "Go to your county" })[0],
    ).toHaveAttribute("href", "/region/county/06001");
  });

  it("asks a visitor with no county where they live", () => {
    render(
      <Decisions
        county={COUNTY}
        statistics={SONOMA}
        reader={{
          isHome: false,
          ownSeat: null,
          boardContacts: false,
          homeHref: null,
        }}
      />,
    );
    expect(
      screen.getAllByRole("link", { name: "Tell us where you live" })[0],
    ).toHaveAttribute("href", "/region/where");
  });

  it("says the signatures are a saved copy when their check failed (#1551)", () => {
    render(
      <Decisions
        county={COUNTY}
        statistics={SONOMA}
        thresholdsSaved
        reader={HOME}
      />,
    );
    expect(
      within(decision("What goes on the ballot")).getByText(
        "Saved copy: this couldn’t be updated just now.",
      ),
    ).toBeInTheDocument();
  });

  it("reads in Spanish for a Spanish reader", async () => {
    await i18n.changeLanguage("es");
    render(<Decisions county={COUNTY} statistics={SONOMA} reader={HOME} />);
    expect(
      screen.getByRole("heading", { level: 2, name: "Qué llega a la boleta" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Fuera de estas áreas")).toBeInTheDocument();
    expect(screen.getAllByText("Lo que puedes hacer").length).toBeGreaterThan(
      0,
    );
  });
});
