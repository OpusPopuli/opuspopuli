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

/** How every $100 splits by area, when the areas can be ranked. */
export interface MoneySplit {
  /** Largest first, then what is outside every area, last. */
  readonly shares: readonly DollarShare[];
  /**
   * The runner-up, when within 5% of the largest: what counts toward an area
   * is a definition, which could swap two that close, so both are named.
   */
  readonly closeBehind: DollarShare | null;
}

export interface MoneyStake {
  readonly total: CountyStatistic;
  /** Spending per resident, for the same year, when it is loaded. */
  readonly perResident: CountyStatistic | null;
  /**
   * The split by area; null when it can't be drawn, and then the total and
   * per-resident figures stand alone.
   */
  readonly split: MoneySplit | null;
  /** Every figure the stake is built from, for its sources. */
  readonly sources: readonly CountyStatistic[];
}

/** How close the runner-up must be to be named: within 5% of the largest. */
const CLOSE_BEHIND = 0.05;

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
 * Where the county's money goes (#1553): its total, with spending per
 * resident for the same year, and every $100 split by area when it can be.
 */
export function moneyStakeOf(
  statistics: readonly CountyStatistic[],
): MoneyStake | null {
  const total = statistics.find((s) => s.metric === "total_spending");
  if (!total || total.value <= 0) return null;
  const perResident =
    statistics.find(
      (s) => s.metric === "spending_per_resident" && sameYear(s, total.vintage),
    ) ?? null;
  const areas = SPENDING_AREAS.map((area) =>
    statistics.find((s) => s.metric === area && sameYear(s, total.vintage)),
  );
  const split = splitOf(total, areas);
  const found = split ? (areas as CountyStatistic[]) : [];
  return {
    total,
    perResident,
    split,
    sources: [total, ...(perResident ? [perResident] : []), ...found],
  };
}

/**
 * Every $100 by area: only when every area is loaded for the total's year,
 * something was spent on them, and they don't add to more than the total. A
 * missing area might be the largest, and figures that don't agree aren't
 * drawn as if they did.
 */
function splitOf(
  total: CountyStatistic,
  areas: readonly (CountyStatistic | undefined)[],
): MoneySplit | null {
  if (areas.some((s) => s === undefined || s.value < 0)) return null;
  const found = areas as CountyStatistic[];
  const inAreas = found.reduce((sum, s) => sum + s.value, 0);
  if (inAreas <= 0 || inAreas > total.value * (1 + 1e-9)) return null;
  const outside = Math.max(0, total.value - inAreas);

  const dollars = apportion([...found.map((s) => s.value), outside], 100);
  const ranked: DollarShare[] = found
    .map((s, i) => ({
      area: s.metric as SpendingArea,
      dollars: dollars[i],
      amount: s.value,
    }))
    .sort((a, b) => b.amount - a.amount);
  const [top, next] = ranked;
  return {
    shares: [
      ...ranked,
      { area: "outside", dollars: dollars[found.length], amount: outside },
    ],
    closeBehind:
      next && top.amount - next.amount < top.amount * CLOSE_BEHIND
        ? next
        : null,
  };
}

export interface BallotStake {
  readonly signatures: number;
  /** Registered voters at the election ballots are counted from. */
  readonly registered: CountyStatistic | null;
  /** Ballots cast at that election, when loaded for the same one. */
  readonly ballots: CountyStatistic | null;
  /** "One signature for every N registered voters": registered ÷ signatures. */
  readonly oneIn: number | null;
  /**
   * Signatures as a share of every 100 who voted: signatures ÷ ballots × 100,
   * shown only from 1 to 100. A primary's ballots can be fewer than the
   * signatures, set from a general election's vote, and "130 of every 100"
   * says nothing.
   */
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
  // The API returns each metric's latest figure only; one with no voters in
  // it can't be drawn against.
  const registered =
    statistics.find((s) => s.metric === "registered_voters" && s.value > 0) ??
    null;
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
      valid && ballots ? perHundred(signatures, ballots.value) : null,
  };
}

function perHundred(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  const share = Math.round((part / whole) * 100);
  return share >= 1 && share <= 100 ? share : null;
}
