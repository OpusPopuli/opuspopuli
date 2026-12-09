/**
 * Which sections a county's page has, and in what order (#1477, plan §2.7,
 * §2.9, §3).
 *
 * Pure, so "no source, no display" is a property a test can state: a
 * section is listed only when it has sourced data. A county with nothing
 * but its threshold gets the ballot decision and nothing else: no empty
 * heading, no "not available yet".
 */

export type CountySection =
  /** Your county: what you can do, first (R3). */
  | "act"
  /** Another county: one line, "Next board meeting: …" (Q10). */
  | "actLine"
  | "leverage"
  | "shape"
  | "board"
  /**
   * The board's decisions, each with its stake and the reader's move
   * (#1553, R8). The ballot decision needs only the county's threshold, so a
   * county page always has it.
   */
  | "decisions"
  /** Every figure, with its source, at the foot (#1553, R8). */
  | "figures";

export interface CountyFacts {
  /** Is this the reader's own county? */
  readonly isHome: boolean;
  /**
   * Residents per seat can be worked out: a sourced population and a loaded
   * roster. The leverage section's only figure since the signatures moved
   * to the ballot decision (#1553).
   */
  readonly hasLeverage: boolean;
  readonly hasShape: boolean;
  /** A board roster is loaded for this county. */
  readonly boardLoaded: boolean;
  readonly hasNextMeeting: boolean;
  /** The next election is on its calendar (your county's Act band, #1490). */
  readonly hasNextElection: boolean;
  /** Your own supervisor resolved to one seat (your county only). */
  readonly hasOwnSeat: boolean;
  /** Your state legislators resolved (your county only). */
  readonly hasLegislators: boolean;
  /**
   * The list of every figure has something to show: a loaded figure, the
   * meetings or measures, or a read that failed, which it says rather than
   * showing none (#1553).
   */
  readonly hasFigures: boolean;
}

/**
 * Whether your county's Act band has anything to act on. The board's
 * contacts count: without district lines, the band lists the whole board
 * rather than "find yours" (§2.9).
 */
export function actHasContent(facts: CountyFacts): boolean {
  return (
    facts.hasNextMeeting ||
    facts.hasNextElection ||
    facts.hasOwnSeat ||
    facts.boardLoaded ||
    facts.hasLegislators
  );
}

/**
 * Where the board's contacts go in your county: in the Act band when no
 * single seat is yours, so the band always says who to contact; then the
 * board isn't listed a second time below.
 */
export function boardInAct(facts: CountyFacts): boolean {
  return facts.isHome && facts.boardLoaded && !facts.hasOwnSeat;
}

/** The sections, in reading order (§2.7). */
export function countySections(facts: CountyFacts): CountySection[] {
  const leverage: CountySection[] = facts.hasLeverage ? ["leverage"] : [];
  const shape: CountySection[] = facts.hasShape ? ["shape"] : [];
  const board: CountySection[] =
    facts.boardLoaded && !boardInAct(facts) ? ["board"] : [];

  // Below the summary, wherever the county: the decisions, then every
  // figure behind them.
  const below: CountySection[] = [
    "decisions",
    ...(facts.hasFigures ? (["figures"] as const) : []),
  ];

  if (facts.isHome) {
    const act: CountySection[] = actHasContent(facts) ? ["act"] : [];
    return [...act, ...leverage, ...shape, ...board, ...below];
  }
  const actLine: CountySection[] = facts.hasNextMeeting ? ["actLine"] : [];
  return [...actLine, ...shape, ...board, ...leverage, ...below];
}

/**
 * Residents per seat on the board: how many people each member answers to.
 * Only from a sourced population and a loaded roster; null otherwise, and
 * then the figure isn't shown.
 */
export function residentsPerSeat(
  population: number | null,
  populationSourced: boolean,
  seatCount: number,
): number | null {
  if (population === null || !populationSourced || seatCount <= 0) return null;
  return Math.round(population / seatCount);
}
