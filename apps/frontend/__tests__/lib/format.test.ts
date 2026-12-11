/**
 * These tests depend on running WEST of UTC, which `jest.globalSetup.js`
 * guarantees by pinning TZ to America/Los_Angeles.
 *
 * #1167 is invisible in UTC: `new Date(utcMidnight).toLocaleDateString()`
 * only shifts the day once the viewer is west of UTC, so in the default CI
 * timezone these assertions pass against the BROKEN implementation and
 * guard nothing.
 *
 * Setting `process.env.TZ` here instead does not work — Node resolves the
 * zone before module code runs. That mistake is why the first version of
 * this file passed locally (where TZ was exported on the command line) and
 * failed in CI.
 */
import {
  localeOf,
  formatCurrency,
  formatDate,
  formatDateTime,
  relativeTime,
  retrievedOn,
} from "@/lib/format";

describe("formatDate", () => {
  describe("date-only values keep their calendar date (#1167)", () => {
    // How a Prisma @db.Date column arrives after the GraphQL DateTime
    // scalar — this is the real wire shape, verified against the API.
    it("renders a UTC-midnight timestamp as that date, not the day before", () => {
      expect(formatDate("2026-06-10T00:00:00.000Z", "en")).toBe("Jun 10, 2026");
    });

    it("handles the no-milliseconds spelling", () => {
      expect(formatDate("2026-11-03T00:00:00Z", "en")).toBe("Nov 3, 2026");
    });

    it("handles the +00:00 offset spelling of the same instant", () => {
      expect(formatDate("2026-06-10T00:00:00.000+00:00", "en")).toBe(
        "Jun 10, 2026",
      );
    });

    it("handles a bare calendar date", () => {
      expect(formatDate("2026-08-28", "en")).toBe("Aug 28, 2026");
    });

    // An election is on the 3rd everywhere; shifting it by the reader's
    // offset is the specific harm this guards against.
    it("does not shift an election date backwards in a westward zone", () => {
      expect(formatDate("2026-11-03T00:00:00.000Z", "en")).not.toBe(
        "Nov 2, 2026",
      );
    });

    it("keeps the year and month correct across a year boundary", () => {
      // The worst case: UTC midnight on Jan 1 renders as Dec 31 of the
      // PREVIOUS year when converted westward.
      expect(formatDate("2026-01-01T00:00:00.000Z", "en")).toBe("Jan 1, 2026");
    });
  });

  describe("real timestamps still convert to local time", () => {
    // Sonoma's Board of Supervisors sits at 15:30 UTC — 08:30 Pacific,
    // same calendar day. A meeting time must localise; only date-only
    // values are exempt.
    it("renders a mid-day UTC timestamp on its local calendar day", () => {
      expect(formatDate("2026-09-15T15:30:00.000Z", "en")).toBe("Sep 15, 2026");
    });

    // Late-evening UTC genuinely IS the previous day in Pacific, and
    // should render that way — the fix must not over-correct.
    it("still moves a late-UTC instant back a day when that is correct", () => {
      expect(formatDate("2026-09-15T03:00:00.000Z", "en")).toBe("Sep 14, 2026");
    });
  });
});

describe("formatDate in the reader's language (#1541)", () => {
  // West of UTC (see the top of this file), so a day slip would show.
  it("reads a date-only value in Spanish, on its own day", () => {
    expect(formatDate("2028-02-21T00:00:00.000Z", "es")).toBe(
      "21 de febrero de 2028",
    );
    expect(formatDate("2026-01-01", "es")).toBe("1 de enero de 2026");
  });

  it("reads a real instant in Spanish, on its local day", () => {
    // 03:00 UTC on the 15th is the 14th in California.
    expect(formatDate("2026-09-15T03:00:00.000Z", "es")).toBe(
      "14 de septiembre de 2026",
    );
  });

  it("takes a regional Spanish tag as Spanish", () => {
    expect(formatDate("2028-02-21", "es-MX")).toBe("21 de febrero de 2028");
    expect(formatDate("2028-02-21", "es_ES")).toBe("21 de febrero de 2028");
  });

  it("reads any other language as English, as the page does", () => {
    expect(formatDate("2028-02-21", "en-US")).toBe("Feb 21, 2028");
    expect(formatDate("2028-02-21", "fr")).toBe("Feb 21, 2028");
    expect(formatDate("2028-02-21", "est")).toBe("Feb 21, 2028");
    expect(formatDate("2028-02-21", "")).toBe("Feb 21, 2028");
  });

  it("names the locale for a weekday or a time", () => {
    expect(localeOf("es")).toBe("es-US");
    expect(localeOf("en")).toBe("en-US");
  });
});

describe("formatDateTime (#1547)", () => {
  // 23:05 UTC is 3:05 PM in California (see the top of this file).
  const AT = "2026-12-11T23:05:00.000Z";

  it("gives the date and the reader's local time, in English", () => {
    expect(formatDateTime(AT, "en")).toBe("Dec 11, 2026, 3:05 PM");
  });

  it("gives them in Spanish for a Spanish reader", () => {
    expect(formatDateTime(AT, "es")).toMatch(/^11 de diciembre de 2026.*3:05/);
  });

  it("returns what it was given when it isn't a date", () => {
    expect(formatDateTime("soon", "en")).toBe("soon");
  });
});

describe("relativeTime (#1547)", () => {
  const NOW = Date.parse("2026-12-11T12:00:00.000Z");
  const ago = (ms: number) => new Date(NOW - ms).toISOString();

  it("says how long ago, in English", () => {
    expect(relativeTime(ago(10_000), "en", NOW)).toBe("now");
    expect(relativeTime(ago(5 * 60_000), "en", NOW)).toBe("5 min. ago");
    expect(relativeTime(ago(3 * 3_600_000), "en", NOW)).toBe("3 hr. ago");
    expect(relativeTime(ago(3 * 86_400_000), "en", NOW)).toBe("3 days ago");
  });

  it("says it in Spanish", () => {
    expect(relativeTime(ago(5 * 60_000), "es", NOW)).toBe("hace 5 min");
    expect(relativeTime(ago(3 * 3_600_000), "es", NOW)).toBe("hace 3 h");
  });

  it("gives the date for a week or more back", () => {
    expect(relativeTime(ago(8 * 86_400_000), "es", NOW)).toBe(
      "3 de diciembre de 2026",
    );
  });

  it("gives the date from exactly a week back", () => {
    expect(relativeTime(ago(7 * 86_400_000), "en", NOW)).toBe("Dec 4, 2026");
    expect(relativeTime(ago(7 * 86_400_000 - 1), "en", NOW)).toBe("6 days ago");
  });

  it("returns what it was given when it isn't a date", () => {
    expect(relativeTime("soon", "en", NOW)).toBe("soon");
    expect(formatDate("soon", "en")).toBe("soon");
  });

  it("reads a moment a clock puts a little ahead as now", () => {
    expect(relativeTime(ago(-30_000), "en", NOW)).toBe("now");
  });
});

describe("retrievedOn", () => {
  it("is the UTC day, in the reader's language", () => {
    // 02:00 UTC on Oct 12 is still Oct 11 in California; the source's day
    // is the 12th.
    expect(retrievedOn("2026-10-12T02:00:00.000Z", "es")).toBe(
      "12 de octubre de 2026",
    );
    expect(retrievedOn("2026-10-12T02:00:00.000Z", "en")).toBe("Oct 12, 2026");
  });

  it("leaves text that isn't a date as it is", () => {
    expect(retrievedOn("not a date", "es")).toBe("not a date");
  });
});

describe("formatCurrency", () => {
  it("formats whole dollars", () => {
    expect(formatCurrency(1234)).toBe("$1,234.00");
  });

  it("formats cents", () => {
    expect(formatCurrency(1234.56)).toBe("$1,234.56");
  });
});
