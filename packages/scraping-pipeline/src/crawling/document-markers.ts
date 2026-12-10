import type {
  LegislativeDigestConfig,
  TitleAndSummaryConfig,
} from "@opuspopuli/common";

/**
 * A source's document markers, compiled (#1560).
 *
 * How a region words the preamble of its title-and-summary documents, and
 * where the legislative digest in its detail documents starts and ends, are
 * the region's own: another state's are worded differently, and a parser
 * carrying one state's wording parses another's to nothing, silently. So
 * each source declares them in its region config, and a source that declares
 * none skips the step rather than borrow another region's wording.
 *
 * Patterns match case-insensitively. A pattern that does not compile reads
 * as none: the regions schema checks them, so one reaching here is a config
 * the schema never saw, and refusing is safer than matching nothing quietly.
 */

/** A configured pattern, compiled; null when absent or not a valid pattern. */
export function compileMarker(pattern: string | undefined): RegExp | null {
  if (!pattern) return null;
  try {
    return new RegExp(pattern, "i");
  } catch {
    return null;
  }
}

export interface TitleAndSummaryMarkers {
  /** The boilerplate every document opens with, stripped. */
  readonly preamble: RegExp;
  /** A measure title, accepted in place of a missing preamble. */
  readonly titlePattern: RegExp | null;
}

export function titleAndSummaryMarkersOf(
  config: TitleAndSummaryConfig | undefined,
): TitleAndSummaryMarkers | null {
  const preamble = compileMarker(config?.preamble);
  if (!preamble) return null;
  return { preamble, titlePattern: compileMarker(config?.titlePattern) };
}

export interface LegislativeDigestMarkers {
  /** The digest's heading. */
  readonly start: RegExp;
  /** What follows it; the earliest match ends the digest. */
  readonly end: RegExp;
}

export function legislativeDigestMarkersOf(
  config: LegislativeDigestConfig | undefined,
): LegislativeDigestMarkers | null {
  const start = compileMarker(config?.start);
  const end = compileMarker(config?.end);
  return start && end ? { start, end } : null;
}
