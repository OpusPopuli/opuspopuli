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
import type {
  CountyStatistic,
  CountyThreshold,
  NextElection,
} from "@/lib/graphql/counties";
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

const ACS = {
  vintage: "2020–2024 ACS 5-year",
  unit: "percent",
  sourceName: "Example Census",
  sourceUrl: "https://census.example.gov/acs",
};
const DOF = {
  vintage: "January 1, 2026",
  sourceName: "Example Finance Department",
  sourceUrl: "https://finance.example.gov/e1.xlsx",
};

/** Sonoma's figures for every row. */
const FULL: CountyStatistic[] = [
  ...SONOMA,
  figure("renter_share", 37.4, ACS),
  figure("rent_burden", 54.8, ACS),
  figure("median_gross_rent", 2158, { ...ACS, unit: "usd", stateValue: 2036 }),
  figure("unincorporated_share", 26.9, { ...DOF, unit: "percent" }),
  figure("unincorporated_population", 130_309, { ...DOF, unit: "people" }),
  figure("language_other_than_english", 27, { ...ACS, stateValue: 44.4 }),
  figure("poverty_rate", 8.9, { ...ACS, stateValue: 12 }),
  figure("median_age", 42.9, { ...ACS, unit: "years", stateValue: 37.9 }),
  figure("median_household_income", 104_674, {
    ...ACS,
    unit: "usd",
    stateValue: 99_122,
  }),
];

const ELECTION_NEXT: NextElection = {
  fips: "06097",
  date: "2028-03-07",
  kind: "PRIMARY",
  name: "Presidential Primary",
  countySpecial: false,
  registrationDeadline: "2028-02-21",
  vbmRequestDeadline: null,
  sourceUrl: "https://sos.example.gov/calendar",
  retrievedAt: "2026-12-01T00:00:00.000Z",
  measuresLoaded: false,
  measures: [],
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

const HOME: DecisionReader = {
  isHome: true,
  ownSeat: null,
  boardContacts: true,
  homeHref: null,
  commentOnPage: false,
};

const SEAT = {
  id: "rep-3",
  name: "Member Three",
} as Representative;

const decision = (name: string) =>
  screen
    .getByRole("heading", { level: 2, name })
    .closest("section") as HTMLElement;

describe("Decisions (#1553)", () => {
  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("puts the seats, the money, land use, the ballot and who gets heard, in that order", () => {
    render(
      <Decisions
        county={COUNTY}
        statistics={FULL}
        seatCount={5}
        reader={HOME}
      />,
    );
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
    ).toEqual([
      "Who holds the 5 seats",
      "Where $1.57B goes",
      "What gets built, and where",
      "What goes on the ballot",
      "Who the county serves, and who gets heard",
    ]);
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
    ).toEqual(["Who holds the seats", "What goes on the ballot"]);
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
        name: "Write to Member Three",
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
          commentOnPage: false,
        }}
      />,
    );
    expect(screen.queryByText("Your move")).not.toBeInTheDocument();
    // One in place of each row's move: the seats, the money and the ballot.
    expect(screen.getAllByText("Is this your county?")).toHaveLength(3);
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
          commentOnPage: false,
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

  describe("who holds the seats", () => {
    it("draws who didn't vote of every 100 registered, with its working", () => {
      render(<Decisions county={COUNTY} statistics={SONOMA} reader={HOME} />);
      const seats = decision("Who holds the seats");
      expect(
        within(seats).getByText(
          "of every 100 registered voters didn't vote in the June 2, 2026 primary",
        ),
      ).toBeInTheDocument();
      expect(within(seats).getByText("45")).toBeInTheDocument();
      expect(
        within(within(seats).getByTestId("turnout"))
          .getAllByRole("listitem")
          .map((li) => li.textContent),
      ).toEqual(["Voted174,913", "Didn't vote145,706"]);
      expect(
        within(seats).getByText(
          "Ballots cast divided by registered voters, in whole voters that add up to 100.",
        ),
      ).toBeInTheDocument();
      expect(
        within(seats).getAllByRole("link", {
          name: /Example Secretary of State/,
        }),
      ).toHaveLength(1);
    });

    it("doesn't date the seats by a county special election, which may carry only measures (R4)", () => {
      render(
        <Decisions
          county={COUNTY}
          statistics={SONOMA}
          election={{ ...ELECTION_NEXT, countySpecial: true }}
          reader={HOME}
        />,
      );
      expect(screen.queryByText(/Next election/)).not.toBeInTheDocument();
    });

    it("uses the published turnout when it's loaded, so the page gives one turnout", () => {
      const turnout = {
        ...SONOMA.find((s) => s.metric === "registered_voters")!,
        metric: "turnout_registered",
        value: 60,
        unit: "percent",
      };
      render(
        <Decisions
          county={COUNTY}
          statistics={[...SONOMA, turnout]}
          reader={HOME}
        />,
      );
      const seats = decision("Who holds the seats");
      expect(within(seats).getByText("40")).toBeInTheDocument();
      expect(
        within(seats).getByText(
          "The turnout of registered voters, as published, in whole voters that add up to 100.",
        ),
      ).toBeInTheDocument();
    });

    it("dates the next election, from its calendar", () => {
      render(
        <Decisions
          county={COUNTY}
          statistics={SONOMA}
          election={ELECTION_NEXT}
          reader={HOME}
        />,
      );
      expect(
        within(decision("Who holds the seats")).getByText(
          "Next election: Mar 7, 2028",
        ),
      ).toBeInTheDocument();
      expect(
        within(decision("Who holds the seats")).getByRole("link", {
          name: /Election calendar/,
        }),
      ).toHaveAttribute("href", "https://sos.example.gov/calendar");
    });

    it("asks the reader to register by the calendar's deadline while it's ahead", () => {
      jest.useFakeTimers({ now: new Date("2026-12-08T12:00:00") });
      try {
        render(
          <Decisions
            county={COUNTY}
            statistics={SONOMA}
            election={ELECTION_NEXT}
            reader={HOME}
          />,
        );
        const seats = decision("Who holds the seats");
        expect(
          within(seats).getByText(
            "Register, or update your address, by Feb 21, 2028.",
          ),
        ).toBeInTheDocument();
        expect(
          within(seats).getByRole("link", {
            name: "Election dates and deadlines",
          }),
        ).toHaveAttribute("href", "https://sos.example.gov/calendar");
      } finally {
        jest.useRealTimers();
      }
    });

    it("has no move once the deadline has passed, or without one (R4)", () => {
      jest.useFakeTimers({ now: new Date("2028-02-22T12:00:00") });
      try {
        const { unmount } = render(
          <Decisions
            county={COUNTY}
            statistics={SONOMA}
            election={ELECTION_NEXT}
            reader={HOME}
          />,
        );
        expect(
          within(decision("Who holds the seats")).queryByText("Your move"),
        ).not.toBeInTheDocument();
        unmount();
        render(
          <Decisions
            county={COUNTY}
            statistics={SONOMA}
            election={{ ...ELECTION_NEXT, registrationDeadline: null }}
            reader={HOME}
          />,
        );
        expect(
          within(decision("Who holds the seats")).queryByText("Your move"),
        ).not.toBeInTheDocument();
      } finally {
        jest.useRealTimers();
      }
    });

    it("isn't drawn without both figures of one election (§3)", () => {
      render(
        <Decisions
          county={COUNTY}
          statistics={SONOMA.filter((s) => s.metric !== "ballots_cast")}
          reader={HOME}
        />,
      );
      expect(
        screen.queryByRole("heading", { name: /Who holds/ }),
      ).not.toBeInTheDocument();
    });
  });

  describe("what gets built", () => {
    it("draws every 100 households, with its working, and who lives outside any city", () => {
      render(<Decisions county={COUNTY} statistics={FULL} reader={HOME} />);
      const land = decision("What gets built, and where");
      expect(
        within(within(land).getByTestId("households"))
          .getAllByRole("listitem")
          .map((li) => li.textContent),
      ).toEqual([
        "Rent, and pay 30% or more20 of 100",
        "Other renters17 of 100",
        "Own their home63 of 100",
      ]);
      expect(within(land).getByText("20")).toBeInTheDocument();
      expect(
        within(land).getByText(
          "37.4% of households rent, and 54.8% of renters pay 30% or more of their income on rent: the two multiplied, in whole households that add up to 100.",
        ),
      ).toBeInTheDocument();
      expect(
        within(land).getByText("130,309 people (26.9%) live outside any city."),
      ).toBeInTheDocument();
      expect(within(land).getByText(/California: \$2,036/)).toBeInTheDocument();
    });

    it("doesn't draw households from an estimate as uncertain as a small county's", () => {
      const uncertain = FULL.map((s) =>
        s.metric === "rent_burden"
          ? { ...s, value: 9.2, marginOfError: 10.3 }
          : s,
      );
      render(
        <Decisions county={COUNTY} statistics={uncertain} reader={HOME} />,
      );
      const land = decision("What gets built, and where");
      expect(within(land).queryByTestId("households")).not.toBeInTheDocument();
      expect(within(land).getByText(/median monthly rent/)).toBeInTheDocument();
    });

    it("asks the reader to write to their supervisor about it", () => {
      render(
        <Decisions
          county={COUNTY}
          statistics={FULL}
          reader={{ ...HOME, ownSeat: SEAT }}
        />,
      );
      expect(
        within(decision("What gets built, and where")).getByRole("link", {
          name: "Write to Member Three",
        }),
      ).toHaveAttribute("href", "/region/representatives/rep-3");
    });
  });

  describe("who gets heard", () => {
    const title = "Who the county serves, and who gets heard";

    it("sets each figure beside the state's", () => {
      render(<Decisions county={COUNTY} statistics={FULL} reader={HOME} />);
      const served = within(decision(title)).getByTestId("served");
      const language = within(served)
        .getByText("speak a language other than English at home")
        .closest("[data-metric]") as HTMLElement;
      expect(within(language).getByText("27%")).toBeInTheDocument();
      expect(
        within(language).getByText("California: 44.4%"),
      ).toBeInTheDocument();
    });

    it("says how often the board met, citing its record", () => {
      render(
        <Decisions
          county={COUNTY}
          statistics={[]}
          activity={{
            meetings: {
              count: 48,
              sourceUrl: "https://meetings.example.gov/events",
              retrievedAt: "2026-12-05T00:00:00.000Z",
            },
            ballots: [],
          }}
          reader={HOME}
        />,
      );
      const heard = decision(title);
      expect(
        within(heard).getByText(
          "The board held 48 meetings in the last 12 months.",
        ),
      ).toBeInTheDocument();
      expect(
        within(heard).getByRole("link", { name: /Meeting record/ }),
      ).toHaveAttribute("href", "https://meetings.example.gov/events");
    });

    it("points to how to comment when the agenda's words are on the page, and not otherwise (R4)", () => {
      const { unmount } = render(
        <Decisions
          county={COUNTY}
          statistics={FULL}
          reader={{ ...HOME, commentOnPage: true }}
        />,
      );
      expect(
        within(decision(title)).getByRole("link", { name: "How to comment" }),
      ).toHaveAttribute("href", "#county-next-meeting");
      unmount();
      render(<Decisions county={COUNTY} statistics={FULL} reader={HOME} />);
      expect(
        within(decision(title)).queryByText("Your move"),
      ).not.toBeInTheDocument();
    });
  });

  it("lists the measures on the county's recent ballots, under the ballot", () => {
    render(
      <Decisions
        county={COUNTY}
        statistics={SONOMA}
        activity={{
          meetings: null,
          ballots: [
            {
              electionDate: "2026-06-02T00:00:00.000Z",
              measures: [{ id: "m-a", title: "Measure A" }],
            },
          ],
        }}
        reader={HOME}
      />,
    );
    expect(
      within(decision("What goes on the ballot")).getByRole("link", {
        name: "Measure A",
      }),
    ).toHaveAttribute("href", "/region/propositions/m-a");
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
