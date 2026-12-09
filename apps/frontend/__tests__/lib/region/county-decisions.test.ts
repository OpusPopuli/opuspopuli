import type { CountyStatistic, CountyThreshold } from "@/lib/graphql/counties";
import {
  apportion,
  ballotStakeOf,
  landStakeOf,
  moneyStakeOf,
  seatsStakeOf,
  servedOf,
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

  it("breaks a tie in remainders by order, so the result is stable", () => {
    expect(apportion([1, 1], 3)).toEqual([2, 1]);
  });
});

describe("moneyStakeOf (#1553)", () => {
  it("splits every $100 by area, largest first, with what's outside them last", () => {
    const stake = moneyStakeOf(SONOMA_SPENDING);
    expect(stake?.split?.shares.map((s) => [s.area, s.dollars])).toEqual([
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
    expect(stake?.split?.shares.reduce((sum, s) => sum + s.dollars, 0)).toBe(
      100,
    );
    expect(stake?.split?.closeBehind).toBeNull();
    expect(stake?.perResident?.value).toBe(3282);
  });

  it("keeps every figure it is built from, for their sources", () => {
    const stake = moneyStakeOf(SONOMA_SPENDING);
    expect(stake?.sources).toHaveLength(SPENDING_AREAS.length + 2);
  });

  it("names the runner-up when it is within 5% of the largest", () => {
    const close = SONOMA_SPENDING.map((s) =>
      s.metric === "spending_public_assistance"
        ? { ...s, value: 410_000_000 }
        : s,
    );
    expect(moneyStakeOf(close)?.split?.closeBehind?.area).toBe(
      "spending_public_assistance",
    );
  });

  it("shows nothing without the total, which every share is of", () => {
    expect(
      moneyStakeOf(
        SONOMA_SPENDING.filter((s) => s.metric !== "total_spending"),
      ),
    ).toBeNull();
  });

  it("draws no split when an area is missing, which might be the largest, and keeps the total", () => {
    const stake = moneyStakeOf(
      SONOMA_SPENDING.filter((s) => s.metric !== "spending_education"),
    );
    expect(stake?.split).toBeNull();
    expect(stake?.total.value).toBe(1_569_097_870);
    expect(stake?.perResident?.value).toBe(3282);
    expect(stake?.sources).toHaveLength(2);
  });

  it("draws no split when nothing was spent on any area", () => {
    const none = SONOMA_SPENDING.map((s) =>
      s.metric.startsWith("spending_") && s.metric !== "spending_per_resident"
        ? { ...s, value: 0 }
        : s,
    );
    expect(moneyStakeOf(none)?.split).toBeNull();
  });

  it("draws no split when an area is for another year", () => {
    const mixed = SONOMA_SPENDING.map((s) =>
      s.metric === "spending_public_ways" ? { ...s, vintage: "FY 2022–23" } : s,
    );
    expect(moneyStakeOf(mixed)?.split).toBeNull();
  });

  it("draws no split when the areas add to more than the total: they don't agree", () => {
    const over = SONOMA_SPENDING.map((s) =>
      s.metric === "total_spending" ? { ...s, value: 1_000_000_000 } : s,
    );
    expect(moneyStakeOf(over)?.split).toBeNull();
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

  it("says nothing per hundred voters when the signatures outnumber the ballots", () => {
    const few = { ...ballots, value: 15_000 };
    expect(ballotStakeOf(COUNTY, [registered, few]).perHundredVoted).toBeNull();
  });

  it("says nothing of shares when there are fewer registered voters than signatures", () => {
    const small = { ...registered, value: 10_000 };
    expect(ballotStakeOf(COUNTY, [small, ballots]).oneIn).toBeNull();
  });

  it("leaves out a registration of no voters, which can't be drawn against", () => {
    const empty = { ...registered, value: 0 };
    const stake = ballotStakeOf(COUNTY, [empty, ballots]);
    expect(stake.registered).toBeNull();
    expect(stake.ballots).toBeNull();
  });

  it("says nothing of shares with no signatures required", () => {
    const stake = ballotStakeOf({ ...COUNTY, signaturesRequired: 0 }, [
      registered,
      ballots,
    ]);
    expect(stake.oneIn).toBeNull();
    expect(stake.perHundredVoted).toBeNull();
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

describe("seatsStakeOf (#1553)", () => {
  const election = { vintage: "June 2, 2026 primary", unit: "people" };
  const registered = figure("registered_voters", 320_619, election);
  const ballots = figure("ballots_cast", 174_913, election);

  it("gives who voted and who didn't of every 100 registered, summing to 100", () => {
    expect(seatsStakeOf([registered, ballots])).toMatchObject({
      voted: 55,
      skipped: 45,
    });
  });

  it("is nothing without both figures of one election", () => {
    expect(seatsStakeOf([registered])).toBeNull();
    expect(seatsStakeOf([ballots])).toBeNull();
    expect(
      seatsStakeOf([
        registered,
        { ...ballots, vintage: "November 5, 2024 general" },
      ]),
    ).toBeNull();
  });

  it("draws nothing when the figures don't agree: more ballots than voters, or no voters", () => {
    expect(
      seatsStakeOf([registered, { ...ballots, value: 400_000 }]),
    ).toBeNull();
    expect(seatsStakeOf([{ ...registered, value: 0 }, ballots])).toBeNull();
  });
});

describe("landStakeOf (#1553)", () => {
  const acs = { vintage: "2020–2024 ACS 5-year", unit: "percent" };
  const dof = { vintage: "January 1, 2026" };
  const renters = figure("renter_share", 37.4, acs);
  const burden = figure("rent_burden", 54.8, acs);
  const share = figure("unincorporated_share", 26.9, {
    ...dof,
    unit: "percent",
  });
  const people = figure("unincorporated_population", 130_309, {
    ...dof,
    unit: "people",
  });
  const rent = figure("median_gross_rent", 2158, { ...acs, unit: "usd" });

  it("splits every 100 households: stretched renters, other renters, owners", () => {
    const stake = landStakeOf([renters, burden]);
    expect(stake?.households).toMatchObject({
      burdened: 20,
      otherRenters: 17,
      owners: 63,
    });
  });

  it("multiplies only shares of one survey year", () => {
    const stake = landStakeOf([
      renters,
      { ...burden, vintage: "2019–2023 ACS 5-year" },
      rent,
    ]);
    expect(stake?.households).toBeNull();
    expect(stake?.rent?.value).toBe(2158);
  });

  it("leaves out a share that isn't one", () => {
    expect(
      landStakeOf([renters, { ...burden, value: 120 }])?.households ?? null,
    ).toBeNull();
  });

  it("counts the people outside any city when their number is of the share's date", () => {
    expect(landStakeOf([share, people])?.outside?.people?.value).toBe(130_309);
    expect(
      landStakeOf([share, { ...people, vintage: "January 1, 2025" }])?.outside
        ?.people,
    ).toBeNull();
  });

  it("keeps every figure it is built from, for their sources", () => {
    expect(
      landStakeOf([renters, burden, share, people, rent])?.sources,
    ).toHaveLength(5);
  });

  it("is nothing with none of its figures", () => {
    expect(landStakeOf([figure("median_age", 40)])).toBeNull();
  });
});

describe("servedOf (#1553)", () => {
  it("gives the loaded figures of who the county serves, in the row's order", () => {
    expect(
      servedOf([
        figure("median_household_income", 104_674),
        figure("median_age", 42.9),
        figure("language_other_than_english", 27),
        figure("rent_burden", 54.8),
      ]).map((s) => s.metric),
    ).toEqual([
      "language_other_than_english",
      "median_age",
      "median_household_income",
    ]);
  });
});
