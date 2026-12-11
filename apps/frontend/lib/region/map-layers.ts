/**
 * What the landing map can shade counties by (#1576), and where each county
 * sits on the ramp. Pure, so the shading is a property a test can state.
 *
 * Two modes are the signature requirement the page argues about. The rest
 * are a county figure the region loads for every county, each pointing at a
 * decision a reader can act on: the next election, where the county board is
 * the local government, and the budget.
 */
import type { FigureFormat } from "./county-figures";

/**
 * How values are spread along the ramp: in proportion, in proportion to
 * their logarithm, or by order alone (each county one step along it).
 */
export type RampScale = "linear" | "log" | "rank";

export interface StatisticModeSpec {
  /** The county figure's metric key. */
  readonly metric: string;
  readonly format: FigureFormat;
  readonly scale: RampScale;
}

/**
 * The county figures the map offers.
 *
 * Spending is shaded by order: two very small counties spend several times
 * what the rest do per resident. On a linear ramp every other county is the
 * same pale shade, and even on a log ramp 51 of 57 sit in its lowest 40%.
 */
export const STATISTIC_MODES = {
  turnout: { metric: "turnout_registered", format: "percent", scale: "linear" },
  unincorporated: {
    metric: "unincorporated_share",
    format: "percent",
    scale: "linear",
  },
  spending: { metric: "spending_per_resident", format: "usd", scale: "rank" },
} as const satisfies Record<string, StatisticModeSpec>;

export type StatisticMode = keyof typeof STATISTIC_MODES;

/**
 * Which quantity the county map encodes.
 *
 * `share` is the default because it is the mode that carries the page's
 * argument: the threshold is pegged to votes *cast*, so its size relative to
 * the electorate moves with turnout. `people` is the raw requirement, on a
 * log ramp because the counts span four orders of magnitude.
 */
export type MapMode = "share" | "people" | StatisticMode;

export const MAP_MODES: readonly MapMode[] = [
  "share",
  "people",
  "turnout",
  "unincorporated",
  "spending",
];

export function isStatisticMode(mode: MapMode): mode is StatisticMode {
  return mode in STATISTIC_MODES;
}

export interface RampBounds {
  readonly min: number;
  readonly max: number;
  /** Every value, smallest first, for a ramp by order. */
  readonly sorted?: readonly number[];
}

/** The smallest and largest value, or 0..1 when there are none. */
export function boundsOf(values: readonly number[]): RampBounds {
  if (values.length === 0) return { min: 0, max: 1, sorted: [] };
  const sorted = [...values].sort((a, b) => a - b);
  return { min: sorted[0], max: sorted[sorted.length - 1], sorted };
}

/** How far along the counties a value sits, 0..1; ties share a place. */
function orderOf(value: number, sorted: readonly number[]): number {
  const below = sorted.filter((v) => v < value).length;
  return sorted.length < 2 ? 0.5 : below / (sorted.length - 1);
}

/**
 * Where a value sits on the ramp, 0..1; null for a county with no figure,
 * which is left unshaded rather than shown as lowest.
 *
 * Log positions are taken from 1 upward, so a zero (a county with no
 * residents outside its cities, say) sits at the bottom rather than at
 * minus infinity.
 */
export function rampPosition(
  value: number | null | undefined,
  scale: RampScale,
  bounds: RampBounds,
): number | null {
  if (value === null || value === undefined) return null;
  if (bounds.max === bounds.min) return 0.5;
  if (scale === "rank") return orderOf(value, bounds.sorted ?? [value]);
  if (scale === "log") {
    const lo = Math.log10(Math.max(1, bounds.min));
    const hi = Math.log10(Math.max(1, bounds.max));
    return hi === lo ? 0.5 : (Math.log10(Math.max(1, value)) - lo) / (hi - lo);
  }
  return (value - bounds.min) / (bounds.max - bounds.min);
}

/**
 * A county's fill, mixed in CSS from the theme's ramp, so the map follows
 * light and dark without reading the stylesheet from script.
 */
export function rampFill(position: number | null): string {
  if (position === null) return "var(--map-ramp-unshaded)";
  const share = Math.round(Math.min(1, Math.max(0, position)) * 100);
  return `color-mix(in srgb, var(--map-ramp-high) ${share}%, var(--map-ramp-low))`;
}
