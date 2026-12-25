/**
 * Per-source rules an `api` source applies around the request (#1630):
 * records it drops before mapping, and the calendar placeholders in its URL.
 *
 * Pure functions, kept out of the handler so the clock and the patterns can
 * be tested without a fetch.
 */

import { safeRegex } from "../extraction/safe-regex.js";

export interface ExclusionRule {
  field: string;
  pattern: RegExp;
}

/**
 * Compile `excludeRecords` once per run. Throws on an invalid or empty
 * pattern: a rule that silently matched nothing would store every record it
 * was written to drop, which is the failure the rule exists to prevent.
 */
export function compileExclusions(
  rules: Record<string, string> | undefined,
): ExclusionRule[] {
  if (!rules) return [];
  return Object.entries(rules).map(([field, raw]) => {
    const pattern = safeRegex(raw);
    if (!pattern) {
      throw new Error(
        `excludeRecords.${field}: invalid pattern ${JSON.stringify(raw)}`,
      );
    }
    return { field, pattern };
  });
}

function matchable(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return undefined;
}

function isExcluded(
  record: Record<string, unknown>,
  rules: ExclusionRule[],
): boolean {
  return rules.some(({ field, pattern }) => {
    const value = matchable(record[field]);
    return value !== undefined && pattern.test(value);
  });
}

/** Split raw records into those kept and the number dropped. */
export function applyExclusions(
  records: Record<string, unknown>[],
  rules: ExclusionRule[],
): { kept: Record<string, unknown>[]; excluded: number } {
  if (rules.length === 0) return { kept: records, excluded: 0 };
  const kept = records.filter((record) => !isExcluded(record, rules));
  return { kept, excluded: records.length - kept.length };
}

const CALENDAR_PLACEHOLDER = /\$\{(year|previousYear)\}/g;

/** Whether a URL or query value carries a calendar placeholder. */
export function hasCalendarPlaceholder(value: string): boolean {
  return /\$\{(?:year|previousYear)\}/.test(value);
}

/**
 * The calendar year at `now` on the wall clock of `timeZone`. Throws on an
 * unknown zone (Intl's RangeError) rather than falling back to the server's.
 */
function yearIn(timeZone: string, now: Date): number {
  const year = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
  }).format(now);
  return Number(year);
}

/**
 * Resolve `${year}` and `${previousYear}` in a URL or query value. Values
 * without one are returned unchanged, so other placeholders (`${stateCode}`,
 * resolved at plugin load) pass through.
 *
 * Requires a zone whenever a placeholder is present: the containers run UTC,
 * which reaches January 1 eight hours ahead of Pacific.
 */
export function resolveCalendarPlaceholders(
  value: string,
  timeZone: string | undefined,
  now: Date,
): string {
  if (!hasCalendarPlaceholder(value)) return value;
  if (!timeZone) {
    throw new Error(
      "api.timezone is required when a source uses ${year} or ${previousYear}",
    );
  }
  let year: number;
  try {
    year = yearIn(timeZone, now);
  } catch {
    throw new Error(`api.timezone: unknown time zone "${timeZone}"`);
  }
  return value.replaceAll(CALENDAR_PLACEHOLDER, (_match, name: string) =>
    String(name === "year" ? year : year - 1),
  );
}
