/**
 * How far your voice carries (#1553, plan R8): how many people share each
 * official the reader elects, from the board up to the state legislature.
 *
 * Pure, so "no source, no display" (§3) is a property a test can state:
 * each share is worked out only from a sourced population and a sourced
 * count of seats, and keeps both, so the page can show its working.
 */
import type {
  CountyStatistic,
  CountyThreshold,
  LegislativeChamber,
} from "@/lib/graphql/counties";

/** A population, with where it comes from. */
export interface SourcedPopulation {
  readonly value: number;
  readonly sourceName: string | null;
  readonly sourceUrl: string;
  /** The date or year it describes, when its source states one. */
  readonly vintage: string | null;
  readonly retrievedAt: string | null;
  /** The statistic it is, when it is one: the state's comes with it. */
  readonly statistic: CountyStatistic | null;
}

/**
 * The county's population, the one figure every share of it is worked out
 * from: the latest loaded statistic, or the threshold's own population
 * when no statistic is loaded. One number, so the page never divides two
 * different populations by the same seats.
 */
export function countyPopulationOf(
  county: CountyThreshold,
  statistics: readonly CountyStatistic[],
): SourcedPopulation | null {
  const stat = statistics.find((s) => s.metric === "population" && s.value > 0);
  if (stat) {
    return {
      value: stat.value,
      sourceName: stat.sourceName,
      sourceUrl: stat.sourceUrl,
      vintage: stat.vintage,
      retrievedAt: stat.retrievedAt,
      statistic: stat,
    };
  }
  if (county.population === null || county.population <= 0) return null;
  if (!county.populationSource) return null;
  return {
    value: county.population,
    sourceName: null,
    sourceUrl: county.populationSource,
    vintage: county.populationAsOf,
    retrievedAt: null,
    statistic: null,
  };
}

/** Residents per board seat; null without a population or a roster. */
export function perSeatOf(
  population: SourcedPopulation | null,
  seatCount: number,
): number | null {
  if (!population || seatCount <= 0) return null;
  return Math.round(population.value / seatCount);
}

/** One chamber's share of the state: about how many people each member has. */
export interface ChamberShare {
  readonly chamber: LegislativeChamber;
  /** The state's population over the chamber's districts, to the thousand. */
  readonly perDistrict: number;
}

export interface Voice {
  readonly population: SourcedPopulation;
  readonly seatCount: number;
  readonly perSeat: number;
  /** The state's population, for the same date as the county's. */
  readonly statePopulation: CountyStatistic | null;
  /** Lower chamber first. Empty without the state's population. */
  readonly chambers: readonly ChamberShare[];
  /**
   * How many times as many people the largest district has as a board seat,
   * whole, and whose district it is; null when it isn't at least twice,
   * which says nothing.
   */
  readonly times: {
    readonly chamber: LegislativeChamber["type"];
    readonly times: number;
  } | null;
}

/** Districts are drawn near-equal, so "about", to the thousand. */
const roundToThousand = (n: number) => Math.round(n / 1000) * 1000;

/**
 * The shares, from the board up. The state's population is the population
 * statistic's state value, which the API gives for the same date as the
 * county's; without it, the chambers aren't shared out.
 */
export function voiceOf(
  county: CountyThreshold,
  statistics: readonly CountyStatistic[],
  seatCount: number,
  chambers: readonly LegislativeChamber[],
): Voice | null {
  const population = countyPopulationOf(county, statistics);
  const perSeat = perSeatOf(population, seatCount);
  if (!population || perSeat === null) return null;
  // The state's population from the same statistic as the county's, so the
  // two are of one date; the threshold's own population has no state's.
  const stat = population.statistic;
  const statePopulation =
    stat && stat.stateValue !== null && stat.stateValue > 0 ? stat : null;
  const shares: ChamberShare[] = statePopulation
    ? chambers
        .filter((c) => c.districts > 0)
        .map((chamber) => ({
          chamber,
          perDistrict: roundToThousand(
            (statePopulation.stateValue as number) / chamber.districts,
          ),
        }))
    : [];
  return {
    population,
    seatCount,
    perSeat,
    statePopulation,
    chambers: shares,
    times: timesOf(shares, perSeat),
  };
}

function timesOf(
  shares: readonly ChamberShare[],
  perSeat: number,
): Voice["times"] {
  const largest = shares.reduce<ChamberShare | null>(
    (most, s) => (most && most.perDistrict >= s.perDistrict ? most : s),
    null,
  );
  if (!largest) return null;
  const times = Math.round(largest.perDistrict / perSeat);
  return times >= 2 ? { chamber: largest.chamber.type, times } : null;
}
