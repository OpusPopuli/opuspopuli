/**
 * "Know your county" (#1490, plan §4 phase 4): which sourced figures go in
 * which theme, in what order, and how each reads.
 *
 * Pure, so "no source, no display" (§3) is a property a test can state: a
 * theme is listed only when the county has at least one of its figures, and
 * a figure only when it is loaded. Nothing here supplies a value.
 */
import type { CountyStatistic } from "@/lib/graphql/counties";

export type CountyTheme =
  | "power"
  | "elections"
  | "money"
  | "people"
  | "housing";

/** How a figure's value is written. */
export type FigureFormat =
  | "percent"
  | "usd"
  | "usdCompact"
  | "number"
  | "years";

interface FigureSpec {
  readonly theme: CountyTheme;
  readonly format: FigureFormat;
}

/**
 * The figures each theme shows, in order (the design of record, v9). A
 * metric not listed here isn't shown: population feeds the leverage
 * figures, and ballots cast is behind turnout. The supervisor race margin is
 * never shown (§3), so it has no entry.
 */
const FIGURES: Readonly<Record<string, FigureSpec>> = {
  unincorporated_share: { theme: "power", format: "percent" },
  registered_voters: { theme: "elections", format: "number" },
  turnout_registered: { theme: "elections", format: "percent" },
  total_spending: { theme: "money", format: "usdCompact" },
  spending_per_resident: { theme: "money", format: "usd" },
  median_household_income: { theme: "people", format: "usd" },
  median_age: { theme: "people", format: "years" },
  language_other_than_english: { theme: "people", format: "percent" },
  poverty_rate: { theme: "people", format: "percent" },
  renter_share: { theme: "housing", format: "percent" },
  median_gross_rent: { theme: "housing", format: "usd" },
  rent_burden: { theme: "housing", format: "percent" },
};

const THEMES: readonly CountyTheme[] = [
  "power",
  "elections",
  "money",
  "people",
  "housing",
];

export interface ThemeFigure {
  readonly metric: string;
  readonly format: FigureFormat;
  readonly statistic: CountyStatistic;
}

export interface ThemeGroup {
  readonly theme: CountyTheme;
  readonly figures: readonly ThemeFigure[];
}

/** The county's themes, each with its figures, empty themes left out. */
export function themesOf(statistics: readonly CountyStatistic[]): ThemeGroup[] {
  const order = Object.keys(FIGURES);
  const known = statistics
    .filter((s) => s.metric in FIGURES)
    .sort((a, b) => order.indexOf(a.metric) - order.indexOf(b.metric));
  return THEMES.map((theme) => ({
    theme,
    figures: known
      .filter((s) => FIGURES[s.metric].theme === theme)
      .map((s) => ({
        metric: s.metric,
        format: FIGURES[s.metric].format,
        statistic: s,
      })),
  })).filter((group) => group.figures.length > 0);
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
