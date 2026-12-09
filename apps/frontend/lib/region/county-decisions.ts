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

const isShare = (s: CountyStatistic) => s.value >= 0 && s.value <= 100;

/**
 * Whether a figure's margin of error is worth showing beside it: when it is
 * a tenth of the figure or more. A small county's ACS estimate can be
 * uncertain enough to change what it says (Alpine's rent burden, 9.2% ±
 * 10.3); a large county's ±0.2 would only clutter.
 */
export function marginWorthShowing(statistic: CountyStatistic): boolean {
  const { marginOfError, value } = statistic;
  if (marginOfError === null || marginOfError <= 0) return false;
  return marginOfError >= Math.abs(value) * 0.1;
}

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

export interface SeatsStake {
  readonly registered: CountyStatistic;
  /** Ballots cast at the same election as the registration. */
  readonly ballots: CountyStatistic;
  /**
   * The turnout as its source publishes it, for the same election, when
   * loaded: the shares are drawn from it, so the row and the list of every
   * figure give one turnout, not one published and one worked out.
   */
  readonly turnout: CountyStatistic | null;
  /** Of every 100 registered voters, how many voted; whole, summing to 100. */
  readonly voted: number;
  readonly skipped: number;
}

/**
 * Who holds the seats (#1553): how many of the county's registered voters
 * chose them, at the last election both figures are loaded for. Only from
 * the registration and the ballots of one election, and only when they
 * agree: more ballots than voters isn't drawn.
 */
export function seatsStakeOf(
  statistics: readonly CountyStatistic[],
): SeatsStake | null {
  const registered = statistics.find(
    (s) => s.metric === "registered_voters" && s.value > 0,
  );
  if (!registered) return null;
  const ballots = statistics.find(
    (s) =>
      s.metric === "ballots_cast" &&
      sameYear(s, registered.vintage) &&
      s.value > 0 &&
      s.value <= registered.value,
  );
  if (!ballots) return null;
  const turnout =
    statistics.find(
      (s) =>
        s.metric === "turnout_registered" &&
        sameYear(s, registered.vintage) &&
        isShare(s),
    ) ?? null;
  const [voted, skipped] = turnout
    ? apportion([turnout.value, 100 - turnout.value], 100)
    : apportion([ballots.value, registered.value - ballots.value], 100);
  return { registered, ballots, turnout, voted, skipped };
}

/** Every 100 households, by whether they rent and are stretched by it. */
export interface HouseholdSplit {
  readonly renterShare: CountyStatistic;
  readonly rentBurden: CountyStatistic;
  /** Renters paying 30% or more of income on rent, of every 100 households. */
  readonly burdened: number;
  readonly otherRenters: number;
  readonly owners: number;
}

export interface LandStake {
  readonly households: HouseholdSplit | null;
  /** The share living outside any city, with their number when loaded. */
  readonly outside: {
    readonly share: CountyStatistic;
    readonly people: CountyStatistic | null;
  } | null;
  readonly rent: CountyStatistic | null;
  /** Every figure the stake is built from, for its sources. */
  readonly sources: readonly CountyStatistic[];
}

/**
 * What gets built, and where (#1553): who rents and is stretched by it, who
 * lives where the board is the only local government, and what rent costs.
 * Null with none of them loaded.
 */
export function landStakeOf(
  statistics: readonly CountyStatistic[],
): LandStake | null {
  const find = (metric: string) =>
    statistics.find((s) => s.metric === metric) ?? null;
  const households = householdsOf(find("renter_share"), find("rent_burden"));
  const outside = outsideOf(
    find("unincorporated_share"),
    find("unincorporated_population"),
  );
  const rent = find("median_gross_rent");
  if (!households && !outside && !rent) return null;
  return {
    households,
    outside,
    rent,
    sources: [
      ...(households ? [households.renterShare, households.rentBurden] : []),
      ...(outside ? [outside.share] : []),
      ...(outside?.people ? [outside.people] : []),
      ...(rent ? [rent] : []),
    ],
  };
}

/**
 * Every 100 households split three ways: renters stretched by rent, other
 * renters, and owners. The renters' share of households times the burdened
 * share of renters, so both must be shares of one survey year.
 */
function householdsOf(
  renterShare: CountyStatistic | null,
  rentBurden: CountyStatistic | null,
): HouseholdSplit | null {
  if (!renterShare || !rentBurden) return null;
  if (!isShare(renterShare) || !isShare(rentBurden)) return null;
  // An estimate as uncertain as its margin says (a small county's survey)
  // isn't drawn as so many exact households; the list of every figure
  // gives it with its margin.
  if (marginWorthShowing(renterShare) || marginWorthShowing(rentBurden)) {
    return null;
  }
  if (!sameYear(rentBurden, renterShare.vintage)) return null;
  const renters = renterShare.value;
  const stretched = (renters * rentBurden.value) / 100;
  const [burdened, otherRenters, owners] = apportion(
    [stretched, renters - stretched, 100 - renters],
    100,
  );
  return { renterShare, rentBurden, burdened, otherRenters, owners };
}

function outsideOf(
  share: CountyStatistic | null,
  people: CountyStatistic | null,
): LandStake["outside"] {
  if (!share || !isShare(share)) return null;
  const counted =
    people && people.value >= 0 && sameYear(people, share.vintage)
      ? people
      : null;
  return { share, people: counted };
}

/** Who the county serves (#1553), in the order the row shows them. */
export const SERVED_FIGURES = [
  "language_other_than_english",
  "poverty_rate",
  "median_age",
  "median_household_income",
] as const;

/** The loaded figures of who the county serves, in order. */
export function servedOf(
  statistics: readonly CountyStatistic[],
): CountyStatistic[] {
  return SERVED_FIGURES.flatMap((metric) => {
    const found = statistics.find((s) => s.metric === metric);
    return found ? [found] : [];
  });
}
