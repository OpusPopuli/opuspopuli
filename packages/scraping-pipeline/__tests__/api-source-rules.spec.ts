import {
  applyExclusions,
  compileExclusions,
  hasCalendarPlaceholder,
  resolveCalendarPlaceholders,
} from "../src/handlers/api-source-rules";

describe("api source rules (#1630)", () => {
  describe("compileExclusions", () => {
    it("is empty when no rules are declared", () => {
      expect(compileExclusions(undefined)).toEqual([]);
    });

    it("throws on an invalid pattern, naming the field", () => {
      expect(() => compileExclusions({ title: "(unclosed" })).toThrow(
        "excludeRecords.title: invalid pattern",
      );
    });

    it("throws on an empty pattern rather than matching nothing", () => {
      expect(() => compileExclusions({ title: "" })).toThrow(
        "excludeRecords.title",
      );
    });
  });

  describe("applyExclusions", () => {
    const records = [
      { id: 1, title: "Board of Supervisors - Regular Meeting" },
      { id: 2, title: "Test Board of Supervisors Meeting" },
      { id: 3, committeeId: 8, title: "City Selection Committee Meeting" },
      { id: 4 },
      { id: 5, title: { nested: "Test" } },
    ];

    it("drops records whose field matches and counts them", () => {
      const { kept, excluded } = applyExclusions(
        records,
        compileExclusions({ title: "^Test " }),
      );
      expect(kept.map((r) => r.id)).toEqual([1, 3, 4, 5]);
      expect(excluded).toBe(1);
    });

    it("matches numbers as their string form", () => {
      const { kept } = applyExclusions(
        records,
        compileExclusions({ committeeId: "^8$" }),
      );
      expect(kept.map((r) => r.id)).toEqual([1, 2, 4, 5]);
    });

    it("drops a record when any one rule matches", () => {
      const { excluded } = applyExclusions(
        records,
        compileExclusions({ title: "^Test ", committeeId: "^8$" }),
      );
      expect(excluded).toBe(2);
    });

    it("returns the same records when there are no rules", () => {
      const { kept, excluded } = applyExclusions(records, []);
      expect(kept).toBe(records);
      expect(excluded).toBe(0);
    });
  });

  describe("resolveCalendarPlaceholders", () => {
    const LA = "America/Los_Angeles";
    // 23:30 Pacific on New Year's Eve is already 07:30 on January 1 in UTC.
    const newYearsEvePacific = new Date("2027-01-01T07:30:00Z");

    it("uses the region's wall clock, not UTC's, at New Year", () => {
      expect(
        resolveCalendarPlaceholders(
          "year=${year}&prior=${previousYear}",
          LA,
          newYearsEvePacific,
        ),
      ).toBe("year=2026&prior=2025");
    });

    it("moves on once the region reaches January 1", () => {
      expect(
        resolveCalendarPlaceholders(
          "${year}",
          LA,
          new Date("2027-01-01T08:30:00Z"),
        ),
      ).toBe("2027");
    });

    it("leaves values without a calendar placeholder unchanged", () => {
      expect(
        resolveCalendarPlaceholders(
          "state=${stateCode}",
          undefined,
          new Date(),
        ),
      ).toBe("state=${stateCode}");
    });

    it("requires a timezone when a placeholder is used", () => {
      expect(() =>
        resolveCalendarPlaceholders("${year}", undefined, new Date()),
      ).toThrow("api.timezone is required");
    });

    it("rejects an unknown timezone instead of using the server's", () => {
      expect(() =>
        resolveCalendarPlaceholders("${year}", "Mars/Olympus", new Date()),
      ).toThrow('unknown time zone "Mars/Olympus"');
    });

    it("detects placeholders", () => {
      expect(hasCalendarPlaceholder("?year=${previousYear}")).toBe(true);
      expect(hasCalendarPlaceholder("?year=2026")).toBe(false);
    });
  });
});
