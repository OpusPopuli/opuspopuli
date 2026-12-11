export const formatCurrency = (amount: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(amount);

/**
 * How a date reads in each of the site's languages (#1541): English as
 * "Feb 21, 2028", Spanish as "21 de febrero de 2028". Spanish spells the
 * month out, as Spanish prose does; "21 feb 2028" reads as a form field.
 * Any other language reads as English, as the rest of the page does.
 */
const DATE_STYLES: Readonly<
  Record<"en" | "es", { locale: string; options: Intl.DateTimeFormatOptions }>
> = {
  en: {
    locale: "en-US",
    options: { year: "numeric", month: "short", day: "numeric" },
  },
  es: {
    locale: "es-US",
    options: { year: "numeric", month: "long", day: "numeric" },
  },
};

/** Whether a reader's language is Spanish: "es", "es-MX", "es_ES". */
const isSpanish = (language: string) => /^es(?:$|[-_])/i.test(language);

const dateStyleOf = (language: string) =>
  isSpanish(language) ? DATE_STYLES.es : DATE_STYLES.en;

/**
 * The locale to format a date, a time or a number in for a reader's
 * language: US conventions, in the reader's words. For the places that need
 * a shape `formatDate` doesn't give (a weekday, a time, a figure).
 */
export const localeOf = (language: string): string =>
  dateStyleOf(language).locale;

/** A bare calendar date, e.g. "2026-08-28". */
const DATE_ONLY = /^(\d{4}-\d{2}-\d{2})$/;

/**
 * A timestamp sitting exactly on UTC midnight, e.g.
 * "2026-06-10T00:00:00.000Z" — which is how a Prisma `@db.Date` column
 * reaches the client once it has been through a GraphQL DateTime scalar.
 * The `+00:00` spelling is accepted too: it is the same instant, and which
 * one a serializer emits is not something this should depend on.
 */
const UTC_MIDNIGHT = /^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.0{1,3})?(?:Z|\+00:00)$/;

/**
 * Formats a date for display in the reader's language (pass
 * `i18n.language`), without moving date-only values across a timezone
 * boundary.
 *
 * ── The bug this fixes (#1167) ───────────────────────────────────────────
 *
 * `new Date("2026-06-10T00:00:00.000Z").toLocaleDateString("en-US", …)`
 * renders **"Jun 9, 2026"** anywhere west of UTC, because it converts an
 * instant into the viewer's local zone. Every California visitor — the
 * entire audience — saw civic dates one day early: bill actions, election
 * dates, filing deadlines.
 *
 * The values that carry this shape are `@db.Date` columns
 * (`bills.lastActionDate`, `propositions.electionDate`). They denote a
 * CALENDAR DATE, not an instant: an election is on November 3rd
 * everywhere, and shifting it by the reader's offset is simply wrong.
 *
 * ── Why a heuristic, and what it costs ───────────────────────────────────
 *
 * The wire format is the same `DateTime` scalar for both a date column and
 * a real timestamp, so intent has to be inferred. Exact UTC midnight means
 * date-only; anything else is a genuine instant and keeps converting to
 * local time, which is what a meeting time needs (Sonoma's board meets at
 * 15:30/16:00 UTC — never midnight — so meetings are unaffected).
 *
 * The one thing this gets wrong: an event genuinely occurring at 00:00 UTC
 * renders as its UTC date rather than the viewer's. That is rare, and it
 * is the far smaller error than shifting every election date on the site.
 * If a real UTC-midnight instant ever needs localising, give it its own
 * formatter rather than removing this branch.
 */
export const formatDate = (dateStr: string, language: string) => {
  const { locale, options } = dateStyleOf(language);
  const calendarDate =
    DATE_ONLY.exec(dateStr)?.[1] ?? UTC_MIDNIGHT.exec(dateStr)?.[1];

  if (calendarDate) {
    const [year, month, day] = calendarDate.split("-").map(Number);
    // Built in UTC and rendered in UTC, so the calendar parts survive
    // untouched regardless of where the reader is.
    return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString(locale, {
      ...options,
      timeZone: "UTC",
    });
  }

  const when = new Date(dateStr);
  // What it was given, rather than "Invalid Date", as the others do.
  return Number.isNaN(when.getTime())
    ? dateStr
    : when.toLocaleDateString(locale, options);
};

/**
 * The day a source was retrieved, in the reader's language. Taken in UTC:
 * these lines are drawn on the server and again in the browser, and a
 * timestamp formatted in each one's own zone can land on different days and
 * make React discard the server's drawing.
 */
export function retrievedOn(retrievedAt: string, language: string): string {
  const when = new Date(retrievedAt);
  return Number.isNaN(when.getTime())
    ? retrievedAt
    : formatDate(when.toISOString().slice(0, 10), language);
}

/**
 * A moment with its time of day, in the reader's language (#1547): "Dec 11,
 * 2026, 3:05 PM", "11 de diciembre de 2026, 15:05". For an instant the
 * reader acted at (a sign-in, a scan), so it reads in the reader's own zone.
 */
export function formatDateTime(dateStr: string, language: string): string {
  const when = new Date(dateStr);
  if (Number.isNaN(when.getTime())) return dateStr;
  const { locale, options } = dateStyleOf(language);
  return when.toLocaleString(locale, {
    ...options,
    hour: "numeric",
    minute: "2-digit",
  });
}

const RELATIVE_STEPS: ReadonlyArray<{
  unit: Intl.RelativeTimeFormatUnit;
  ms: number;
  below: number;
}> = [
  { unit: "minute", ms: 60_000, below: 60 },
  { unit: "hour", ms: 3_600_000, below: 24 },
  { unit: "day", ms: 86_400_000, below: 7 },
];

/**
 * How long ago a moment was, in the reader's language (#1547): "5 min.
 * ago", "hace 3 h". A week or more back gives the date instead.
 */
export function relativeTime(
  date: string | Date,
  language: string,
  now: number = Date.now(),
): string {
  const when = new Date(date).getTime();
  if (Number.isNaN(when)) return String(date);
  const dateStr = new Date(when).toISOString();
  const elapsed = Math.max(0, now - when);
  const format = new Intl.RelativeTimeFormat(localeOf(language), {
    numeric: "auto",
    style: "short",
  });
  if (elapsed < 60_000) return format.format(0, "second");
  const step = RELATIVE_STEPS.find((s) => elapsed / s.ms < s.below);
  return step
    ? format.format(-Math.floor(elapsed / step.ms), step.unit)
    : formatDate(dateStr, language);
}
