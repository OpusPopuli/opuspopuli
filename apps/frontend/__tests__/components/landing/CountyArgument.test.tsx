/**
 * The landing argument states the region's own rule (#1559): its statewide
 * figures, its share and what it is a share of, and its law, linked. None of
 * it is written into the page; a region that declares no rule gets the
 * argument without the figures.
 */
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import i18n from "@/lib/i18n";
import { CountyArgument } from "@/components/landing/CountyArgument";
import type { InitiativeRules } from "@/lib/region/initiative";

const RULES: InitiativeRules = {
  county: {
    citation: "Example Elections Code §100",
    url: "https://law.example.gov/100",
    share: 0.1,
    specialElectionShare: 0.2,
    denominator: "GOVERNOR_VOTES",
    year: 2022,
  },
  statewide: {
    statuteSignatures: 546_651,
    amendmentSignatures: 874_641,
    statuteShare: 0.05,
    amendmentShare: 0.08,
    denominator: "GOVERNOR_VOTES",
    votes: 10_933_018,
    year: 2022,
    citation: "Example Constitution, article 2",
    url: "https://law.example.gov/const/2",
    sourceUrl: "https://elections.example.gov/sov.xlsx",
    retrievedAt: "2026-09-03T00:00:00.000Z",
  },
};

describe("CountyArgument (#1559)", () => {
  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("states the state's figures and the county's share, from the rule", () => {
    render(<CountyArgument rules={RULES} />);

    expect(screen.getByText(/needs 546,651 signatures/)).toBeInTheDocument();
    expect(screen.getByText(/amendment 874,641/)).toBeInTheDocument();
    expect(
      screen.getByText(/it is 10% of the ballots cast for Governor in 2022/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Figures reflect the 2022 election/),
    ).toBeInTheDocument();
  });

  it("cites and links the law, with its stronger tier", () => {
    render(<CountyArgument rules={RULES} />);

    expect(
      screen.getByRole("link", { name: "Example Elections Code §100" }),
    ).toHaveAttribute("href", "https://law.example.gov/100");
    expect(
      screen.getByText(/A petition at 20% compels a special election/),
    ).toBeInTheDocument();
  });

  it("says it in Spanish, in Spanish numbers", async () => {
    await i18n.changeLanguage("es");
    render(<CountyArgument rules={RULES} />);

    expect(screen.getByText(/requiere 546\.651 firmas/)).toBeInTheDocument();
    expect(
      screen.getByText(/las boletas emitidas para Gobernador en 2022/),
    ).toBeInTheDocument();
  });

  it("makes the argument without figures or law when the region declares none", () => {
    render(<CountyArgument />);

    expect(screen.queryByText(/\d{3},\d{3}/)).toBeNull();
    expect(screen.queryByText(/§/)).toBeNull();
    expect(
      screen.getByText(/every figure links to the public record/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Figures reflect/)).toBeNull();
  });
});
