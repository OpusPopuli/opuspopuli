import {
  resolveCompositeTemplate,
  zonedWallClockToISO,
} from "../src/extraction/composite-template";
import { FieldTransformer } from "../src/extraction/field-transformer";

/**
 * Composite templates build a field (in practice `externalId`) from values the
 * item already has — the HTML counterpart of BulkDownloadConfig.compositeKey.
 * See #1164: measures pages carry the election date once per page, so the
 * discriminating half of the key is page-scoped and the other half item-scoped.
 */
describe("resolveCompositeTemplate (#1164)", () => {
  it("interpolates plain placeholders", () => {
    const { value, missing } = resolveCompositeTemplate(
      "sonoma-{letter}-{year}",
      { letter: "e", year: "2026" },
    );
    expect(value).toBe("sonoma-e-2026");
    expect(missing).toEqual([]);
  });

  it("date formatter trims an ISO timestamp to the calendar day", () => {
    // date_parse emits a full ISO string; raw interpolation would leak
    // "T00:00:00.000Z" into the upsert key.
    const { value } = resolveCompositeTemplate(
      "california-sonoma-{electionDate:date}-measure-{letter:lower}",
      { electionDate: "2026-11-03T00:00:00.000Z", letter: "AB" },
    );
    expect(value).toBe("california-sonoma-2026-11-03-measure-ab");
  });

  it("supports lower, upper, trim and slug formatters", () => {
    const data = {
      a: "MiXeD",
      b: "MiXeD",
      c: "  padded  ",
      d: "City of Rohnert Park — Sales Tax",
    };
    expect(
      resolveCompositeTemplate("{a:lower}|{b:upper}|{c:trim}|{d:slug}", data)
        .value,
    ).toBe("mixed|MIXED|padded|city-of-rohnert-park-sales-tax");
  });

  it("resolves dot-nested paths", () => {
    const { value } = resolveCompositeTemplate("{contactInfo.phone}", {
      contactInfo: { phone: "555-1234" },
    });
    expect(value).toBe("555-1234");
  });

  it("yields nothing when a placeholder is missing — never a half-built key", () => {
    const { value, missing } = resolveCompositeTemplate(
      "california-sonoma-{electionDate:date}-measure-{letter}",
      { letter: "e" },
    );
    // "california-sonoma--measure-e" would be a corrupt upsert key.
    expect(value).toBeUndefined();
    expect(missing).toEqual(["electionDate"]);
  });

  it("treats empty-string and null values as missing", () => {
    expect(
      resolveCompositeTemplate("{a}-{b}", { a: "", b: "x" }).value,
    ).toBeUndefined();
    expect(
      resolveCompositeTemplate("{a}-{b}", { a: null, b: "x" }).value,
    ).toBeUndefined();
  });

  it("rejects object/array values as key parts", () => {
    const { value, missing } = resolveCompositeTemplate("{offices}", {
      offices: [{ name: "Sacramento" }],
    });
    expect(value).toBeUndefined();
    expect(missing).toEqual(["offices"]);
  });

  it("reports every missing placeholder, not just the first", () => {
    const { missing } = resolveCompositeTemplate("{a}-{b}-{c}", { b: "x" });
    expect(missing).toEqual(["a", "c"]);
  });

  it("rejects a template with a brace group the syntax cannot parse", () => {
    // Templates are reproduced by the structural-analysis LLM from config
    // hints, so a stray space or hyphen is a live failure mode. Copying the
    // unparsed group through verbatim would emit a corrupt upsert key and
    // report it as fully resolved.
    const spaced = resolveCompositeTemplate(
      "california-sonoma-{electionDate : date}-measure-{letter}",
      { electionDate: "2026-11-03T00:00:00.000Z", letter: "e" },
    );
    expect(spaced.value).toBeUndefined();
    expect(spaced.missing).toContain("{electionDate : date}");

    const hyphenated = resolveCompositeTemplate("{election-date}", {
      electionDate: "2026-11-03T00:00:00.000Z",
    });
    expect(hyphenated.value).toBeUndefined();
  });

  it("does not read up the prototype chain", () => {
    // {constructor} / {toString} would otherwise stringify a built-in into
    // the key; typeof a function is not "object" so the object guard misses it.
    for (const path of ["toString", "constructor", "hasOwnProperty"]) {
      const { value } = resolveCompositeTemplate(`{${path}}`, { a: "x" });
      expect(value).toBeUndefined();
    }
  });

  describe(":date formatter is host-timezone independent", () => {
    // Before #1647 date_parse built LOCAL midnight, so on a host at a positive
    // offset its UTC string named the PREVIOUS day, and Measure E keyed to
    // 2026-11-03 in Los Angeles but 2026-11-02 in Berlin — the same measure
    // landing as two rows after a host move. date_parse now returns UTC
    // midnight; the round trip is the invariant, on whatever host runs this.
    it("round-trips date_parse output back to the source calendar day", () => {
      const iso = FieldTransformer.apply("November 3, 2026, General Election", {
        type: "date_parse",
      });
      expect(iso).toBe("2026-11-03T00:00:00.000Z");

      const { value } = resolveCompositeTemplate("{d:date}", { d: iso });
      expect(value).toBe("2026-11-03");
    });

    it("treats exact UTC midnight as the day it names", () => {
      const { value } = resolveCompositeTemplate("{d:date}", {
        d: "2026-11-03T00:00:00.000Z",
      });
      expect(value).toBe("2026-11-03");
    });

    it("passes a bare YYYY-MM-DD through unchanged", () => {
      const { value } = resolveCompositeTemplate("{d:date}", {
        d: "2026-11-03",
      });
      expect(value).toBe("2026-11-03");
    });

    it("takes a timestamp with an offset as the day written", () => {
      const { value } = resolveCompositeTemplate("{d:date}", {
        d: "2026-11-03T18:00:00-08:00",
      });
      expect(value).toBe("2026-11-03");
    });
  });

  it("passes through an unknown formatter rather than dropping the value", () => {
    const { value } = resolveCompositeTemplate("{a:bogus}", { a: "Keep" });
    expect(value).toBe("Keep");
  });

  it("coerces numeric values", () => {
    const { value } = resolveCompositeTemplate("district-{district}", {
      district: 5,
    });
    expect(value).toBe("district-5");
  });
});

describe("zonedWallClockToISO", () => {
  const LA = "America/Los_Angeles";

  it.each([
    // The forms the Legistar API already sends.
    ["2026-10-29 2:45 PM", "2026-10-29T21:45:00.000Z"],
    ["2026-10-29T14:45:00", "2026-10-29T21:45:00.000Z"],
    ["2026-10-29", "2026-10-29T07:00:00.000Z"],
    // The forms the Assembly daily file and the Senate calendar print.
    ["2026-10-29 5pm", "2026-10-30T00:00:00.000Z"],
    ["2026-10-29 11am", "2026-10-29T18:00:00.000Z"],
    ["2026-10-28 3:30 p.m.", "2026-10-28T22:30:00.000Z"],
    ["2026-10-29 5 p.m.", "2026-10-30T00:00:00.000Z"],
    ["2026-10-29 12 a.m.", "2026-10-29T07:00:00.000Z"],
    // The Senate prints the time and the room on one line.
    [
      "2026-10-28 3:30 p.m. - (Closed Session) - 1021 O Street, Room 2200",
      "2026-10-28T22:30:00.000Z",
    ],
    // After the DST change on 2026-11-01, Pacific is UTC-8.
    ["2026-11-05 9am", "2026-11-05T17:00:00.000Z"],
  ])("reads %p as Pacific wall-clock", (naive, expected) => {
    expect(zonedWallClockToISO(naive, LA)).toBe(expected);
  });

  it("refuses an hour with neither minutes nor a meridiem", () => {
    expect(zonedWallClockToISO("2026-10-29 5", LA)).toBeUndefined();
  });

  it.each(["2026-10-29 TBD", "2026-10-29 Upon adjournment"])(
    "refuses %p rather than read it as midnight",
    (naive) => {
      expect(zonedWallClockToISO(naive, LA)).toBeUndefined();
    },
  );

  it("refuses a date it would have to guess at", () => {
    expect(zonedWallClockToISO("10/29/26 5pm", LA)).toBeUndefined();
  });
});

// #1618: Contra Costa's Legistar titles a seat "District III Supervisor";
// the district must be "3" to meet its boundary and its externalId.
describe("resolveCompositeTemplate — {field:number}", () => {
  const district = (title: string) =>
    resolveCompositeTemplate("supervisor-{title:number}", { title }).value;

  it.each([
    ["District III Supervisor", "supervisor-3"],
    ["District I Supervisor", "supervisor-1"],
    ["District IV Supervisor", "supervisor-4"],
    ["Supervisorial District IX", "supervisor-9"],
    ["District XL", "supervisor-40"],
    ["District 4", "supervisor-4"],
    ["District 05", "supervisor-5"],
  ])("reads %p as %p", (title, expected) => {
    expect(district(title)).toBe(expected);
  });

  it("prefers digits over a Roman-looking word", () => {
    expect(district("CA District 12")).toBe("supervisor-12");
  });

  it("does not read lower-case words or malformed numerals", () => {
    expect(district("in civic life")).toBeUndefined();
    expect(district("District IIII")).toBeUndefined();
  });

  it("leaves the composite unresolved when there is no number", () => {
    const r = resolveCompositeTemplate("supervisor-{title:number}", {
      title: "At-large Supervisor",
    });
    expect(r.value).toBeUndefined();
    expect(r.missing).toEqual(["title"]);
  });

  it("treats any formatter that yields nothing as missing", () => {
    expect(
      resolveCompositeTemplate("x-{name:slug}", { name: "!!!" }).value,
    ).toBeUndefined();
  });
});
