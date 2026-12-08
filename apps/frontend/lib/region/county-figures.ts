/**
 * Every figure the county page shows, in one plain list at its foot (#1553,
 * plan R8), for anyone checking the decision rows' working: which metrics
 * are listed, in what order, and how each is written.
 *
 * Pure, so "no source, no display" (§3) is a property a test can state: a
 * figure is listed only when it is loaded, and a metric not named here isn't
 * guessed at. Nothing here supplies a value.
 */
import type {
  CountyActivityData,
  CountyBallot,
  CountyMeetingsCount,
  CountyStatistic,
} from "@/lib/graphql/counties";
import { SPENDING_AREAS } from "./county-decisions";

/** How a figure's value is written. */
export type FigureFormat =
  | "percent"
  | "usd"
  | "usdCompact"
  | "number"
  | "years";

/**
 * The listed figures, in the order of the decision rows they stand behind:
 * the people and the seats, the money, land use, then who the county serves.
 * The supervisor race margin is never shown (§3), so it has no entry.
 */
const FORMATS: ReadonlyArray<readonly [string, FigureFormat]> = [
  ["population", "number"],
  ["unincorporated_population", "number"],
  ["unincorporated_share", "percent"],
  ["registered_voters", "number"],
  ["ballots_cast", "number"],
  ["turnout_registered", "percent"],
  ["total_spending", "usdCompact"],
  ["spending_per_resident", "usd"],
  ...SPENDING_AREAS.map((area) => [area, "usdCompact"] as const),
  ["renter_share", "percent"],
  ["rent_burden", "percent"],
  ["median_gross_rent", "usd"],
  ["median_household_income", "usd"],
  ["poverty_rate", "percent"],
  ["language_other_than_english", "percent"],
  ["median_age", "years"],
];

const FORMAT_OF: ReadonlyMap<string, FigureFormat> = new Map(FORMATS);

/** How a listed metric is written; null for one this page doesn't list. */
export function formatOf(metric: string): FigureFormat | null {
  return FORMAT_OF.get(metric) ?? null;
}

export interface ListedFigure {
  readonly metric: string;
  readonly format: FigureFormat;
  readonly statistic: CountyStatistic;
}

/**
 * A row of the list: a loaded figure, or one of the two the page works out
 * from the county's own record rather than its statistics: residents per
 * seat, and the signatures a county measure needs.
 */
export type ListRow =
  | { readonly kind: "figure"; readonly figure: ListedFigure }
  | { readonly kind: "perSeat" }
  | { readonly kind: "signatures" };

/** Where the two worked-out rows go: after these, as the design lists them. */
const PER_SEAT_AFTER = "population";
const SIGNATURES_AFTER = "turnout_registered";

/**
 * The list's rows, in order: each loaded figure, with the worked-out rows in
 * their places whether or not the figure before them is loaded. Whether a
 * worked-out row can be shown is the caller's to decide.
 */
export function listOf(statistics: readonly CountyStatistic[]): ListRow[] {
  const loaded = new Map(statistics.map((s) => [s.metric, s]));
  return FORMATS.flatMap(([metric, format]): ListRow[] => {
    const found = loaded.get(metric);
    const row: ListRow[] = found
      ? [{ kind: "figure", figure: { metric, format, statistic: found } }]
      : [];
    if (metric === PER_SEAT_AFTER) row.push({ kind: "perSeat" });
    if (metric === SIGNATURES_AFTER) row.push({ kind: "signatures" });
    return row;
  });
}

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
 * Whether the state's value of a figure is worth showing beside it: for a
 * share, a median or a per-person figure, where it says whether the county
 * is unusual. Beside a count or a total (registered voters, spending), the
 * state's is only bigger, and says nothing about the county.
 */
export function comparable(format: FigureFormat): boolean {
  return format === "percent" || format === "usd" || format === "years";
}

/**
 * Whether a figure comes from the Census Bureau's Data API, whose terms
 * require a notice wherever its figures are shown.
 */
export function fromCensusApi(statistic: CountyStatistic): boolean {
  try {
    return new URL(statistic.sourceUrl).host === "api.census.gov";
  } catch {
    return false;
  }
}

/**
 * The board's meetings and the county's recent measures (#1490), or null
 * when there are none to show.
 *
 * - the meetings held in the period, only with a source a reader can open
 *   (§3): `SourceLink` links https alone, and a count beside a source that
 *   can't be followed isn't shown;
 * - the county's last two ballots that carried measures and have been
 *   held, only when its measures are in the record. A ballot still to come
 *   isn't "decided", and its measures are the Act band's next election.
 *   With none on file, nothing is said: which ballots had none isn't known,
 *   so "no measures" would be a guess.
 */
export interface CivicActivity {
  readonly meetings: (CountyMeetingsCount & { sourceUrl: string }) | null;
  readonly ballots: readonly CountyBallot[];
}

/** How many held ballots are shown. */
const BALLOTS_SHOWN = 2;

export function civicActivityOf(
  data: CountyActivityData | undefined,
  now: Date = new Date(),
): CivicActivity | null {
  const counted = data?.meetingsCount ?? null;
  const meetings =
    counted?.sourceUrl?.startsWith("https://") === true
      ? { ...counted, sourceUrl: counted.sourceUrl }
      : null;
  const today = now.toISOString().slice(0, 10);
  const measures = data?.countyMeasures;
  const ballots = measures?.loaded
    ? measures.elections
        .filter(
          (ballot) =>
            ballot.measures.length > 0 &&
            ballot.electionDate.slice(0, 10) < today,
        )
        .slice(0, BALLOTS_SHOWN)
    : [];
  if (meetings === null && ballots.length === 0) return null;
  return { meetings, ballots };
}

/**
 * The start of "the last 12 months": a year before today, as a UTC
 * midnight. A day, not an instant, so the query's variables stay the same
 * all day and its cached answer is reused rather than refetched each render.
 */
export function activitySince(now: Date = new Date()): string {
  const day = new Date(
    Date.UTC(now.getUTCFullYear() - 1, now.getUTCMonth(), now.getUTCDate()),
  );
  return day.toISOString();
}
