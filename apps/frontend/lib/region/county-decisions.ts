/**
 * The county page, decisions first (#1553, plan R8): the figures behind each
 * decision the board makes, as a reader can act on them.
 *
 * Pure, so "no source, no display" (§3) is a property a test can state: a
 * decision's stake is built only from loaded figures, and only when they
 * agree with each other (one year, one election). A derived figure keeps
 * what it is derived from, so the page can show its working.
 */
import type { CountyStatistic, CountyThreshold } from "@/lib/graphql/counties";

/**
 * What a county spends on each of its functions (#1536), as its source
 * defines them: in California, the County Budget Act's, from the State
 * Controller.
 */
export const SPENDING_AREAS = [
  "spending_public_protection",
  "spending_public_assistance",
  "spending_health_sanitation",
  "spending_general_government",
  "spending_public_ways",
  "spending_recreation_culture",
  "spending_debt_service",
  "spending_education",
] as const;

export type SpendingArea = (typeof SPENDING_AREAS)[number];

/** A share of every $100 spent: an area's, or what is outside them all. */
export interface DollarShare {
  readonly area: SpendingArea | "outside";
  /** Whole dollars of every $100; the shares sum to 100. */
  readonly dollars: number;
  /** What the county spent on it, in dollars. */
  readonly amount: number;
}

export interface MoneyStake {
  readonly total: CountyStatistic;
  /** Spending per resident, for the same year, when it is loaded. */
  readonly perResident: CountyStatistic | null;
  /** Largest first, then what is outside every area, last. */
  readonly shares: readonly DollarShare[];
  /** The largest area's own figure. */
  readonly largest: CountyStatistic;
  /** Every figure the stake is built from, for its sources. */
  readonly sources: readonly CountyStatistic[];
}

/**
 * Whole numbers that sum to `total`, each as near its exact share as can be:
 * the floors, then a unit each to the largest remainders. Rounding each
 * share alone can leave $99 or $101 of every $100.
 */
export function apportion(values: readonly number[], total: number): number[] {
  const sum = values.reduce((a, b) => a + b, 0);
  if (sum <= 0) return values.map(() => 0);
  const exact = values.map((v) => (v / sum) * total);
  const floors = exact.map(Math.floor);
  let left = total - floors.reduce((a, b) => a + b, 0);
  const byRemainder = exact
    .map((e, i) => ({ i, r: e - floors[i] }))
    .sort((a, b) => b.r - a.r || a.i - b.i);
  for (const { i } of byRemainder) {
    if (left <= 0) break;
    floors[i] += 1;
    left -= 1;
  }
  return floors;
}

const sameYear = (s: CountyStatistic, vintage: string) => s.vintage === vintage;

/**
 * Where the county's money goes, as every $100 it spent (#1553): only when
 * its total and every area are loaded for one year, and the areas don't add
 * to more than the total. A missing area might be the largest, and areas
 * from two years don't add up.
 */
export function moneyStakeOf(
  statistics: readonly CountyStatistic[],
): MoneyStake | null {
  const total = statistics.find((s) => s.metric === "total_spending");
  if (!total || total.value <= 0) return null;
  const areas = SPENDING_AREAS.map((area) =>
    statistics.find((s) => s.metric === area && sameYear(s, total.vintage)),
  );
  if (areas.some((s) => s === undefined || s.value < 0)) return null;
  const found = areas as CountyStatistic[];
  const inAreas = found.reduce((sum, s) => sum + s.value, 0);
  // The areas and what is outside them are every dollar once: more in the
  // areas than in all would be two figures that don't agree.
  if (inAreas > total.value * (1 + 1e-9)) return null;
  const outside = Math.max(0, total.value - inAreas);

  const amounts = [...found.map((s) => s.value), outside];
  const dollars = apportion(amounts, 100);
  const ranked = found
    .map((s, i) => ({
      area: s.metric as SpendingArea,
      dollars: dollars[i],
      amount: s.value,
    }))
    .sort((a, b) => b.amount - a.amount);
  const perResident =
    statistics.find(
      (s) => s.metric === "spending_per_resident" && sameYear(s, total.vintage),
    ) ?? null;
  const largest = found.find((s) => s.metric === ranked[0].area) ?? found[0];
  return {
    total,
    perResident,
    shares: [
      ...ranked,
      { area: "outside", dollars: dollars[found.length], amount: outside },
    ],
    largest,
    sources: [total, ...(perResident ? [perResident] : []), ...found],
  };
}

export interface BallotStake {
  readonly signatures: number;
  /** Registered voters at the election ballots are counted from. */
  readonly registered: CountyStatistic | null;
  /** Ballots cast at that election, when loaded for the same one. */
  readonly ballots: CountyStatistic | null;
  /** "1 in N registered voters": registered ÷ signatures, rounded. */
  readonly oneIn: number | null;
  /** Of every 100 who voted, how many signatures: signatures ÷ ballots. */
  readonly perHundredVoted: number | null;
}

/**
 * What it takes to put a measure on the county ballot (#1553): the
 * signatures, set against the electorate when its figures are loaded. Ballots
 * cast are used only for the same election as the registration.
 */
export function ballotStakeOf(
  county: CountyThreshold,
  statistics: readonly CountyStatistic[],
): BallotStake {
  const signatures = county.signaturesRequired;
  const registered =
    statistics.find((s) => s.metric === "registered_voters") ?? null;
  const ballots = registered
    ? (statistics.find(
        (s) => s.metric === "ballots_cast" && sameYear(s, registered.vintage),
      ) ?? null)
    : null;
  const valid = signatures > 0;
  return {
    signatures,
    registered,
    ballots,
    oneIn:
      valid && registered && registered.value >= signatures
        ? Math.round(registered.value / signatures)
        : null,
    perHundredVoted:
      valid && ballots && ballots.value > 0
        ? Math.round((signatures / ballots.value) * 100)
        : null,
  };
}
