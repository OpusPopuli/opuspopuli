import { FieldTransformer } from "../src/extraction/field-transformer";

describe("FieldTransformer", () => {
  describe("trim", () => {
    it("should trim whitespace", () => {
      expect(FieldTransformer.apply("  hello world  ", { type: "trim" })).toBe(
        "hello world",
      );
    });
  });

  describe("lowercase", () => {
    it("should convert to lowercase", () => {
      expect(FieldTransformer.apply("HELLO WORLD", { type: "lowercase" })).toBe(
        "hello world",
      );
    });
  });

  describe("uppercase", () => {
    it("should convert to uppercase", () => {
      expect(FieldTransformer.apply("hello world", { type: "uppercase" })).toBe(
        "HELLO WORLD",
      );
    });
  });

  describe("strip_html", () => {
    it("should remove HTML tags", () => {
      expect(
        FieldTransformer.apply("<b>Bold</b> and <i>italic</i>", {
          type: "strip_html",
        }),
      ).toBe("Bold and italic");
    });

    it("should handle nested tags", () => {
      expect(
        FieldTransformer.apply("<div><p><a href='x'>Link</a></p></div>", {
          type: "strip_html",
        }),
      ).toBe("Link");
    });
  });

  describe("url_resolve", () => {
    it("should resolve relative URLs", () => {
      expect(
        FieldTransformer.apply(
          "/members/42",
          { type: "url_resolve" },
          "https://www.assembly.ca.gov",
        ),
      ).toBe("https://www.assembly.ca.gov/members/42");
    });

    it("should preserve absolute URLs", () => {
      expect(
        FieldTransformer.apply(
          "https://other.com/page",
          { type: "url_resolve" },
          "https://www.assembly.ca.gov",
        ),
      ).toBe("https://other.com/page");
    });

    it("should return value as-is when no base URL", () => {
      expect(
        FieldTransformer.apply("/members/42", { type: "url_resolve" }),
      ).toBe("/members/42");
    });
  });

  describe("regex_replace", () => {
    it("should apply regex replacement", () => {
      expect(
        FieldTransformer.apply("District: 30", {
          type: "regex_replace",
          params: { pattern: "District:\\s*", replacement: "District " },
        }),
      ).toBe("District 30");
    });

    it("should return value if no pattern provided", () => {
      expect(FieldTransformer.apply("test", { type: "regex_replace" })).toBe(
        "test",
      );
    });

    it("should handle global flag", () => {
      expect(
        FieldTransformer.apply("a-b-c", {
          type: "regex_replace",
          params: { pattern: "-", replacement: "_", flags: "g" },
        }),
      ).toBe("a_b_c");
    });
  });

  describe("name_format", () => {
    it("should convert 'Last, First' to 'First Last'", () => {
      expect(
        FieldTransformer.apply("Smith, John", { type: "name_format" }),
      ).toBe("John Smith");
    });

    it("should handle names without comma", () => {
      expect(
        FieldTransformer.apply("John Smith", { type: "name_format" }),
      ).toBe("John Smith");
    });

    it("should normalize whitespace", () => {
      expect(
        FieldTransformer.apply("  John   Smith  ", { type: "name_format" }),
      ).toBe("John Smith");
    });

    it("should handle extra whitespace around comma", () => {
      expect(
        FieldTransformer.apply("  Smith ,  John  ", { type: "name_format" }),
      ).toBe("John Smith");
    });
  });

  // date_parse returns UTC midnight of the day written in the source, so
  // every expectation is an exact string — the result must not depend on
  // the host's TZ (run this suite under TZ=America/Los_Angeles and
  // TZ=Pacific/Kiritimati to see it hold) (#1647).
  describe("date_parse", () => {
    const parse = (value: string, format?: string) =>
      FieldTransformer.apply(value, {
        type: "date_parse",
        ...(format && { params: { format } }),
      });
    const day = (ymd: string) => `${ymd}T00:00:00.000Z`;

    it.each([
      ["November 3, 2026", "2026-11-03"],
      ["Feb 17, 2026", "2026-02-17"],
      ["November 3rd, 2026 Statewide General Election", "2026-11-03"],
      ["June 2nd, 2026", "2026-06-02"],
      ["March 1st 2027", "2027-03-01"],
      ["August 22ND, 2026", "2026-08-22"],
      ["September 14th, 2021 Recall", "2021-09-14"],
      ["Tuesday, March 3, 2026", "2026-03-03"],
      ["Sept 15, 2026", "2026-09-15"],
      ["Jan. 15, 2026", "2026-01-15"],
      ["15 January 2026", "2026-01-15"],
      ["3rd Nov. 2026", "2026-11-03"],
      ["Item 5 of 2026, heard March 3, 2026", "2026-03-03"],
      ["Jan-15-2026", "2026-01-15"],
      ["15-Jan-2026", "2026-01-15"],
    ])("reads the long date in %s", (input, ymd) => {
      expect(parse(input)).toBe(day(ymd));
    });

    it.each([
      ["02/17/26", "2026-02-17"],
      ["12/25/2025", "2025-12-25"],
      ["Filed 2/29/24", "2024-02-29"],
      ["01-15-2026", "2026-01-15"],
      ["1-15-26", "2026-01-15"],
      ["01.15.2026", "2026-01-15"],
      ["12/31/99", "1999-12-31"],
      ["12/31/30", "2030-12-31"],
    ])("reads the US date in %s", (input, ymd) => {
      expect(parse(input)).toBe(day(ymd));
    });

    it.each([
      ["2026-03-15", "2026-03-15"],
      ["2026/3/15", "2026-03-15"],
      ["2026.01.15", "2026-01-15"],
      ["2026-01-15 (rescheduled)", "2026-01-15"],
      ["2026-01-15T00:00:00", "2026-01-15"],
      ["2026-01-15T18:00:00-08:00", "2026-01-15"],
      ["0099-02-28", "0099-02-28"],
    ])("reads the ISO date in %s, ignoring what follows it", (input, ymd) => {
      expect(parse(input)).toBe(day(ymd));
    });

    it("leaves an already-normalised date as it is", () => {
      expect(parse("2026-01-15T00:00:00.000Z")).toBe(day("2026-01-15"));
    });

    it.each([
      "02/31/2026",
      "2026-02-29",
      "2024-13-01",
      "2026-01-00",
      "2026-01-155",
      "02/17/123",
      "01-15/2026",
      "v1.2.26.4",
      "February 29, 1900",
      "April 31st, 2026",
      "November 3x, 2026",
      "constructor 3, 2026",
      "not a date",
    ])("keeps %s as text instead of rolling or guessing", (input) => {
      expect(parse(input)).toBe(input);
    });

    it("never throws, and returns an unread value trimmed", () => {
      expect(() => parse("2026-99-99 TBD")).not.toThrow();
      expect(parse("  date pending  ")).toBe("date pending");
    });

    it.each([
      ["us", "01/02/2026 or 2026-03-04", "2026-01-02"],
      ["iso", "01/02/2026 or 2026-03-04", "2026-03-04"],
      ["long", "2026-03-04, i.e. March 5, 2026", "2026-03-05"],
      ["MM/DD/YYYY", "2026-03-04 or 01/02/2026", "2026-01-02"],
      ["MM/dd/yy", "2026-03-04 or 01/02/26", "2026-01-02"],
      ["MM-DD-YYYY", "2026-03-04 or 01-02-2026", "2026-01-02"],
      ["YYYY-MM-DD", "01/02/2026 or 2026-03-04", "2026-03-04"],
      ["MMMM D, YYYY", "01/02/2026 or March 5, 2026", "2026-03-05"],
    ])("tries the form format %s names first", (format, input, ymd) => {
      expect(parse(input, format)).toBe(day(ymd));
    });

    it.each([
      ["us", "January 15, 2026"],
      ["iso", "01/15/2026"],
      ["long", "2026-01-15"],
      ["MMMM DD, YYYY", "2026-01-15"],
      ["MM/DD/YYYY", "Jan 15, 2026"],
      ["dd.mm.yyyy", "01/15/2026"],
    ])(
      "still reads other forms when format %s doesn't fit %s",
      (format, input) => {
        expect(parse(input, format)).toBe(day("2026-01-15"));
      },
    );

    it("reports through onDateParse whether a date was found", () => {
      const seen: boolean[] = [];
      const record = (parsed: boolean) => seen.push(parsed);
      FieldTransformer.apply(
        "Jan 5, 2026",
        { type: "date_parse" },
        undefined,
        record,
      );
      FieldTransformer.apply("TBD", { type: "date_parse" }, undefined, record);
      FieldTransformer.apply(
        "Jan 5, 2026",
        { type: "trim" },
        undefined,
        record,
      );
      expect(seen).toEqual([true, false]);
    });
  });

  describe("unknown transform type", () => {
    // Per-process dedup means we need a fresh module per test to
    // consistently observe the first-warning path.
    let warnSpy: jest.SpyInstance;
    let Fresh: typeof FieldTransformer;

    beforeEach(() => {
      jest.resetModules();
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const NestCommon = require("@nestjs/common");
      warnSpy = jest
        .spyOn(NestCommon.Logger.prototype, "warn")
        .mockImplementation();
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      Fresh = require("../src/extraction/field-transformer").FieldTransformer;
    });

    afterEach(() => {
      warnSpy.mockRestore();
    });

    it('warns when transform.type is unknown (e.g. "regex" instead of "regex_replace")', () => {
      // Cast through unknown — TS literal-union forbids "regex" at compile
      // time, but DB-loaded manifests bypass that check at runtime.
      const result = Fresh.apply(
        "ACA 13 (Ward) Voting thresholds. (Res. Ch. 176, 2023) (PDF)",
        {
          type: "regex" as unknown as "regex_replace",
          params: { pattern: "^([A-Z]+\\s*\\d+)" },
        },
      );

      // Value passes through unchanged — we don't break callers with bad data,
      // but the warning surfaces the bug instead of failing silently.
      expect(result).toBe(
        "ACA 13 (Ward) Voting thresholds. (Res. Ch. 176, 2023) (PDF)",
      );
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const message = warnSpy.mock.calls[0][0] as string;
      expect(message).toContain('Unknown transform type "regex"');
      expect(message).toContain("regex_replace");
      expect(message).toContain('extractionMethod: "regex"');
    });

    it("dedupes warnings — same unknown type repeated does not spam the log", () => {
      Fresh.apply("a", { type: "bogus" as unknown as "regex_replace" });
      Fresh.apply("b", { type: "bogus" as unknown as "regex_replace" });
      Fresh.apply("c", { type: "bogus" as unknown as "regex_replace" });
      expect(warnSpy).toHaveBeenCalledTimes(1);
    });

    it("warns separately for distinct unknown types", () => {
      Fresh.apply("a", { type: "regex" as unknown as "regex_replace" });
      Fresh.apply("b", { type: "extract" as unknown as "regex_replace" });
      expect(warnSpy).toHaveBeenCalledTimes(2);
    });
  });
});
