/**
 * Which sections a county's page has, and in what order (#1477, plan §2.7,
 * §2.9, §3).
 *
 * Pure, so "no source, no display" is a property a test can state: a
 * section is listed only when it has sourced data. A county with nothing
 * but its threshold gets the leverage figures and nothing else: no empty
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
  /** "Know your county": the sourced figures, in themes (#1490). */
  | "know";

export interface CountyFacts {
  /** Is this the reader's own county? */
  readonly isHome: boolean;
  /** The county's threshold record loaded: signatures, and maybe population. */
  readonly hasThreshold: boolean;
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
   * "Know your county" has something to show: a figure in a theme, civic
   * activity, or a read that failed, which the section says rather than
   * showing none (#1490).
   */
  readonly hasKnow: boolean;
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
  const leverage: CountySection[] = facts.hasThreshold ? ["leverage"] : [];
  const shape: CountySection[] = facts.hasShape ? ["shape"] : [];
  const board: CountySection[] =
    facts.boardLoaded && !boardInAct(facts) ? ["board"] : [];

  // Depth below the summary, wherever the county: the themes come last.
  const know: CountySection[] = facts.hasKnow ? ["know"] : [];

  if (facts.isHome) {
    const act: CountySection[] = actHasContent(facts) ? ["act"] : [];
    return [...act, ...leverage, ...shape, ...board, ...know];
  }
  const actLine: CountySection[] = facts.hasNextMeeting ? ["actLine"] : [];
  return [...actLine, ...shape, ...board, ...leverage, ...know];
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
