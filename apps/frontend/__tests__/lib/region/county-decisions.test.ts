import type { CountyStatistic, CountyThreshold } from "@/lib/graphql/counties";
import {
  apportion,
  ballotStakeOf,
  moneyStakeOf,
  SPENDING_AREAS,
} from "@/lib/region/county-decisions";

const figure = (
  metric: string,
  value: number,
  overrides: Partial<CountyStatistic> = {},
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
  ...overrides,
});

/** Sonoma County, FY 2023–24, as the State Controller reports it (UAT). */
const SONOMA_SPENDING: CountyStatistic[] = [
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
];

const COUNTY = {
  fips: "06097",
  name: "Sonoma",
  signaturesRequired: 19_746,
  sourceUrl: "https://sos.example.gov/results",
  retrievedAt: "2026-12-02T00:00:00.000Z",
} as CountyThreshold;

describe("apportion", () => {
  it("gives whole numbers that add up exactly, nearest the exact shares", () => {
    const parts = apportion([1, 1, 1], 100);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(100);
    expect(parts).toEqual([34, 33, 33]);
  });

  it("gives nothing of nothing", () => {
    expect(apportion([0, 0], 100)).toEqual([0, 0]);
  });
});

describe("moneyStakeOf (#1553)", () => {
  it("splits every $100 by area, largest first, with what's outside them last", () => {
    const stake = moneyStakeOf(SONOMA_SPENDING);
    expect(stake?.shares.map((s) => [s.area, s.dollars])).toEqual([
      ["spending_public_protection", 27],
      ["spending_public_assistance", 19],
      ["spending_health_sanitation", 17],
      ["spending_general_government", 10],
      ["spending_public_ways", 6],
      ["spending_recreation_culture", 6],
      ["spending_debt_service", 2],
      ["spending_education", 0],
      ["outside", 13],
    ]);
    expect(stake?.shares.reduce((sum, s) => sum + s.dollars, 0)).toBe(100);
    expect(stake?.largest.metric).toBe("spending_public_protection");
    expect(stake?.perResident?.value).toBe(3282);
  });

  it("keeps every figure it is built from, for their sources", () => {
    const stake = moneyStakeOf(SONOMA_SPENDING);
    expect(stake?.sources).toHaveLength(SPENDING_AREAS.length + 2);
  });

  it("shows nothing without the total, which every share is of", () => {
    expect(
      moneyStakeOf(
        SONOMA_SPENDING.filter((s) => s.metric !== "total_spending"),
      ),
    ).toBeNull();
  });

  it("shows nothing when an area is missing, which might be the largest", () => {
    expect(
      moneyStakeOf(
        SONOMA_SPENDING.filter((s) => s.metric !== "spending_education"),
      ),
    ).toBeNull();
  });

  it("shows nothing when an area is for another year", () => {
    const mixed = SONOMA_SPENDING.map((s) =>
      s.metric === "spending_public_ways" ? { ...s, vintage: "FY 2022–23" } : s,
    );
    expect(moneyStakeOf(mixed)).toBeNull();
  });

  it("shows nothing when the areas add to more than the total: they don't agree", () => {
    const over = SONOMA_SPENDING.map((s) =>
      s.metric === "total_spending" ? { ...s, value: 1_000_000_000 } : s,
    );
    expect(moneyStakeOf(over)).toBeNull();
  });

  it("leaves spending per resident out when it is for another year", () => {
    const stale = SONOMA_SPENDING.map((s) =>
      s.metric === "spending_per_resident"
        ? { ...s, vintage: "FY 2022–23" }
        : s,
    );
    expect(moneyStakeOf(stale)?.perResident).toBeNull();
  });
});

describe("ballotStakeOf (#1553)", () => {
  const election = {
    vintage: "June 2, 2026 primary",
    unit: "people",
  } as const;
  const registered = figure("registered_voters", 320_619, election);
  const ballots = figure("ballots_cast", 174_913, election);

  it("sets the signatures against the registered voters and those who voted", () => {
    const stake = ballotStakeOf(COUNTY, [registered, ballots]);
    expect(stake.signatures).toBe(19_746);
    expect(stake.oneIn).toBe(16);
    expect(stake.perHundredVoted).toBe(11);
  });

  it("uses ballots cast only from the same election as the registration", () => {
    const other = { ...ballots, vintage: "November 5, 2024 general" };
    const stake = ballotStakeOf(COUNTY, [registered, other]);
    expect(stake.ballots).toBeNull();
    expect(stake.perHundredVoted).toBeNull();
    expect(stake.oneIn).toBe(16);
  });

  it("is the signatures alone without the electorate's figures", () => {
    const stake = ballotStakeOf(COUNTY, []);
    expect(stake).toMatchObject({
      signatures: 19_746,
      registered: null,
      ballots: null,
      oneIn: null,
      perHundredVoted: null,
    });
  });
});
