/**
 * Field Transformer
 *
 * Applies post-extraction transforms to field values.
 * Supports date parsing, name formatting, URL resolution,
 * regex replacement, and basic string transforms.
 */

import { Logger } from "@nestjs/common";
import type { FieldTransform } from "@opuspopuli/common";
import { safeRegex } from "./safe-regex.js";

/**
 * Applies a FieldTransform to an extracted string value.
 */
export class FieldTransformer {
  private static readonly logger = new Logger(FieldTransformer.name);

  /**
   * Set of transform types we've already warned about, so unknown types
   * encountered repeatedly during a sync don't spam the log. The set is
   * lifetime-of-process; restart clears it.
   */
  private static readonly warnedUnknownTypes = new Set<string>();

  /**
   * Apply a transform to a raw extracted value.
   *
   * `date_parse` never throws: a value it cannot read as a calendar date is
   * returned trimmed and unchanged, and `onDateParse(false)` is called so the
   * caller can count the miss (#1647). Every other transform ignores the
   * callback.
   *
   * @param value - The raw extracted string
   * @param transform - The transform to apply
   * @param baseUrl - Base URL for resolving relative URLs
   * @param onDateParse - Told whether a `date_parse` found a date
   * @returns Transformed string value
   */
  static apply(
    value: string,
    transform: FieldTransform,
    baseUrl?: string,
    onDateParse?: (parsed: boolean) => void,
  ): string {
    if (transform.type === "date_parse") {
      const parsed = FieldTransformer.parseDate(value, transform.params);
      onDateParse?.(parsed !== undefined);
      return parsed ?? value.trim();
    }
    return FieldTransformer.applyText(value, transform, baseUrl);
  }

  private static applyText(
    value: string,
    transform: FieldTransform,
    baseUrl?: string,
  ): string {
    switch (transform.type) {
      case "trim":
        return value.trim();

      case "lowercase":
        return value.toLowerCase();

      case "uppercase":
        return value.toUpperCase();

      case "strip_html":
        return FieldTransformer.stripHtml(value);

      case "url_resolve":
        return FieldTransformer.resolveUrl(value, baseUrl);

      case "regex_replace":
        return FieldTransformer.regexReplace(value, transform.params);

      case "name_format":
        return FieldTransformer.formatName(value);

      default:
        // Unknown transform type — log once per type per process so a
        // typo or LLM hallucination ("regex" instead of "regex_replace")
        // surfaces instead of silently passing the value through. The
        // FieldTransformType union enforces this at compile time, but
        // manifests loaded from the DB are typed `unknown` at runtime
        // and bypass the check. See scraping-pipeline #604 / region #632
        // — debugging this took hours because the symptom was "extraction
        // returns 0 items" with no error pointing at the cause.
        FieldTransformer.warnUnknownType(transform.type);
        return value;
    }
  }

  private static warnUnknownType(type: string): void {
    if (FieldTransformer.warnedUnknownTypes.has(type)) return;
    FieldTransformer.warnedUnknownTypes.add(type);
    FieldTransformer.logger.warn(
      `Unknown transform type "${type}" — value passed through unchanged. ` +
        `Valid types: trim, lowercase, uppercase, strip_html, url_resolve, ` +
        `regex_replace, name_format, date_parse. ` +
        `If you need substring extraction via regex, use ` +
        `extractionMethod: "regex" with regexPattern + regexGroup on the ` +
        `field mapping itself, NOT a transform.`,
    );
  }

  /**
   * Strip HTML tags from a string, returning only text content.
   */
  private static stripHtml(value: string): string {
    // Use iterative parsing instead of regex to avoid ReDoS concerns
    let result = "";
    let inTag = false;
    for (const ch of value) {
      if (ch === "<") {
        inTag = true;
      } else if (ch === ">") {
        inTag = false;
      } else if (!inTag) {
        result += ch;
      }
    }
    return result.trim();
  }

  /**
   * Resolve a relative URL against a base URL.
   */
  private static resolveUrl(value: string, baseUrl?: string): string {
    if (!baseUrl || !value) {
      return value;
    }

    // Already absolute
    if (value.startsWith("http://") || value.startsWith("https://")) {
      return value;
    }

    try {
      return new URL(value, baseUrl).href;
    } catch {
      return value;
    }
  }

  /**
   * Apply a regex replacement.
   * Expects params.pattern and params.replacement.
   */
  private static regexReplace(
    value: string,
    params?: Record<string, string>,
  ): string {
    if (!params?.pattern) {
      return value;
    }
    const regex = safeRegex(params.pattern, params.flags ?? "g");
    if (!regex) {
      return value;
    }
    return value.replace(regex, params.replacement ?? "");
  }

  /**
   * Format a name from "Last, First" to "First Last".
   * If no comma found, returns the value as-is with normalized whitespace.
   */
  private static formatName(value: string): string {
    const trimmed = value.trim();

    if (trimmed.includes(",")) {
      const parts = trimmed.split(",").map((p) => p.trim());
      if (parts.length >= 2 && parts[0] && parts[1]) {
        return `${parts[1]} ${parts[0]}`;
      }
    }

    // Normalize whitespace
    return trimmed.replaceAll(/\s+/g, " ");
  }

  /**
   * Read the calendar date written in a cell or heading and return it as
   * UTC midnight, e.g. "2026-11-03T00:00:00.000Z". Returns undefined when no
   * real calendar date is found (#1647).
   *
   * Only the matched year, month and day are used — never the whole string —
   * so trailing text ("2026-01-15 (rescheduled)") can't make it throw, the
   * result doesn't depend on the host's time zone, and an impossible day
   * ("02/31/2026") is rejected instead of rolling into the next month. A
   * timestamp yields the date as written ("2026-01-15T18:00:00-08:00" →
   * 2026-01-15); the time is not kept.
   *
   * Params:
   * - format: which form to try first. Accepts "us", "iso", "long", or a
   *   pattern such as "MM/DD/YYYY" or "MMMM D, YYYY" (manifests written by
   *   structural analysis use both). The other forms are still tried after
   *   it, so a wrong hint can't turn every value into a miss.
   */
  private static parseDate(
    value: string,
    params?: Record<string, string>,
  ): string | undefined {
    const text = value.trim();
    for (const form of dateFormOrder(params?.format)) {
      const date = DATE_READERS[form](text);
      if (date) return date;
    }
    return undefined;
  }
}

// ── date_parse (#1647) ───────────────────────────────────────────────────

type DateForm = "long" | "us" | "iso";

/** The order forms are tried in when no format hint is given. */
const DEFAULT_DATE_FORMS: readonly DateForm[] = ["long", "us", "iso"];

/**
 * Map a format hint to the form it names. Accepts the documented keywords
 * and the pattern style structural analysis writes ("MM/DD/YYYY",
 * "MM/dd/yy", "MMMM D, YYYY", "YYYY-MM-DD"). Unknown hints name nothing.
 */
export function dateFormOfHint(format?: string): DateForm | undefined {
  const hint = format?.trim().toLowerCase();
  if (!hint) return undefined;
  if (hint === "us" || hint === "iso" || hint === "long") return hint;
  if (/^y{4}[-/.]/.test(hint)) return "iso";
  if (/^m{1,2}[-/.]d{1,2}[-/.]/.test(hint)) return "us";
  if (hint.includes("mmm")) return "long";
  return undefined;
}

/** The hinted form first, then the rest in the default order. */
function dateFormOrder(format?: string): readonly DateForm[] {
  const hinted = dateFormOfHint(format);
  if (!hinted) return DEFAULT_DATE_FORMS;
  return [hinted, ...DEFAULT_DATE_FORMS.filter((form) => form !== hinted)];
}

const DATE_READERS: Record<DateForm, (text: string) => string | undefined> = {
  long: readLongDate,
  us: readUsDate,
  iso: readIsoDate,
};

// "January 15, 2026", "Jan. 15 2026", "Sept 3rd, 2026", "Jan-15-2026",
// "Tuesday, March 3, 2026"
const MONTH_FIRST =
  /\b([a-z]+)\.?[\s-]+(\d{1,2})(?:st|nd|rd|th)?,?[\s-]+(\d{4})(?!\d)/gi;
// "15 January 2026", "3rd Nov. 2026", "15-Jan-2026"
const DAY_FIRST =
  /(?<!\d)(\d{1,2})(?:st|nd|rd|th)?[\s-]+([a-z]+)\.?,?[\s-]+(\d{4})(?!\d)/gi;
// "02/17/26", "2/17/2026", "01-15-2026", "01.15.2026" — one separator throughout
const US_DATE =
  /(?<![\d.])(\d{1,2})([-/.])(\d{1,2})\2(\d{4}|\d{2})(?![\d/.-]?\d)/;
// "2026-02-17", "2026/2/17", "2026.01.15", and the date in "2026-02-17T09:00:00Z"
const ISO_DATE = /(?<!\d)(\d{4})([-/.])(\d{1,2})\2(\d{1,2})(?!\d)/;

/**
 * Long-form dates, month first or day first, with an optional ordinal
 * suffix and an optional period after an abbreviated month. Every match is
 * tried, so a leading word that isn't a month ("Item 5 of 2026") doesn't
 * hide a real date later in the text.
 *
 * The ordinal suffix is optional because county election pages write dates
 * both ways (Solano heads its election "November 3rd, 2026 Statewide
 * General Election").
 */
function readLongDate(text: string): string | undefined {
  for (const m of text.matchAll(MONTH_FIRST)) {
    const date = calendarDate(+m[3], monthNumber(m[1]), +m[2]);
    if (date) return date;
  }
  for (const m of text.matchAll(DAY_FIRST)) {
    const date = calendarDate(+m[3], monthNumber(m[2]), +m[1]);
    if (date) return date;
  }
  return undefined;
}

/** US month/day/year, with "/", "-" or "." between the parts. */
function readUsDate(text: string): string | undefined {
  const m = US_DATE.exec(text);
  if (!m) return undefined;
  const year = m[4].length === 2 ? fullYear(Number(m[4])) : Number(m[4]);
  return calendarDate(year, Number(m[1]) - 1, Number(m[3]));
}

/**
 * A two-digit year as 20YY, unless that is more than ten years ahead —
 * then it is 19YY, so "12/31/99" on an old filing reads as 1999, not 2099.
 */
function fullYear(twoDigits: number, now: Date = new Date()): number {
  const pivot = (now.getUTCFullYear() % 100) + 10;
  return twoDigits > pivot ? 1900 + twoDigits : 2000 + twoDigits;
}

function readIsoDate(text: string): string | undefined {
  const m = ISO_DATE.exec(text);
  if (!m) return undefined;
  return calendarDate(Number(m[1]), Number(m[3]) - 1, Number(m[4]));
}

/**
 * UTC midnight of a calendar day, or undefined when the day doesn't exist
 * (Feb 31, month 13, day 0). setUTCFullYear is used rather than Date.UTC
 * because Date.UTC reads a year below 100 as 19YY.
 */
function calendarDate(
  year: number,
  month: number,
  day: number,
): string | undefined {
  if (month < 0) return undefined;
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  const sameDay =
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month &&
    date.getUTCDate() === day;
  return sameDay ? date.toISOString() : undefined;
}

const MONTHS: ReadonlyMap<string, number> = new Map(
  [
    ["january", "jan"],
    ["february", "feb"],
    ["march", "mar"],
    ["april", "apr"],
    ["may"],
    ["june", "jun"],
    ["july", "jul"],
    ["august", "aug"],
    ["september", "sept", "sep"],
    ["october", "oct"],
    ["november", "nov"],
    ["december", "dec"],
  ].flatMap((names, month) => names.map((name) => [name, month] as const)),
);

/**
 * Zero-based month from a name or abbreviation, or -1. A Map, not an object
 * literal, so a word like "constructor" can't resolve to a prototype member.
 */
function monthNumber(month: string): number {
  return MONTHS.get(month.toLowerCase()) ?? -1;
}
