/**
 * An election calendar's key-dates page, read by the pipeline (#1496): a
 * static manifest (as a region's config declares it) through the manifest
 * extractor, then the domain mapper's calendar days and checks.
 *
 * The page is synthetic ("Example State"), laid out as a state's election
 * office lays out its own: the election in a heading, a two-column table of
 * what happens and when.
 */
import {
  DataType,
  type DataSourceConfig,
  type StructuralManifest,
} from "@opuspopuli/common";
import { ManifestExtractorService } from "../src/extraction/manifest-extractor.service";
import {
  DomainMapperService,
  calendarDayOf,
} from "../src/mapping/domain-mapper.service";

const PAGE_URL = "https://elections.example.gov/2028-general/key-dates";

/** The manifest a region would declare for its key-dates pages. */
const RULES: StructuralManifest["extractionRules"] = {
  containerSelector: "main",
  itemSelector: ".content",
  fieldMappings: [
    {
      fieldName: "name",
      selector: "h2",
      extractionMethod: "regex",
      regexPattern: "^(.+?) - [A-Z][a-z]+ \\d{1,2}, \\d{4}$",
      regexGroup: 1,
      required: true,
    },
    {
      fieldName: "date",
      selector: "h2",
      extractionMethod: "regex",
      regexPattern: " - ([A-Z][a-z]+ \\d{1,2}, \\d{4})$",
      regexGroup: 1,
      required: true,
    },
    {
      fieldName: "kind",
      selector: "h2",
      extractionMethod: "regex",
      regexPattern: "\\b(Primary|General|Special)\\b",
      regexGroup: 1,
      transform: { type: "lowercase" },
      required: true,
    },
    {
      fieldName: "electionDay",
      selector: "tr:has(td:contains('Election Day')) td:nth-of-type(2)",
      extractionMethod: "text",
      required: true,
    },
    {
      fieldName: "registrationDeadline",
      selector: "tr:has(td:contains('register to vote')) td:nth-of-type(2)",
      extractionMethod: "text",
      required: true,
    },
  ],
};

function page(heading: string, rows: [string, string][]): string {
  const body = rows
    .map(([what, when]) => `<tr><td>${what}</td><td>${when}</td></tr>`)
    .join("");
  return `<html><body><header><h1>Key Dates and Deadlines</h1></header>
    <main><div class="content">
      <form><select><option>English</option></select></form>
      <h2>${heading}</h2>
      <table><tbody><tr><th>Description of Event</th><th>Deadline*</th></tr>${body}</tbody></table>
    </div></main>
    <footer><h2>Contact us</h2></footer></body></html>`;
}

const GENERAL: [string, string][] = [
  ["Ballots begin mailing to voters", "October 9, 2028"],
  [
    "Last day&nbsp; to register to vote for the general election",
    "October 23, 2028*",
  ],
  ["Early voting sites open", "October 28 &ndash; November 6, 2028"],
  ["Election Day - polls open 7 a.m. to 8 p.m.", "November 7, 2028"],
  [
    "Mail ballots postmarked on or before Election Day must arrive by",
    "November 14, 2028",
  ],
];

const manifest: StructuralManifest = {
  id: "m",
  regionId: "example-state",
  sourceUrl: PAGE_URL,
  dataType: DataType.ELECTION_DATES,
  version: 1,
  structureHash: "h",
  promptHash: "p",
  extractionRules: RULES,
  confidence: 1,
  successCount: 0,
  failureCount: 0,
  isActive: true,
  createdAt: new Date(),
};

const source: DataSourceConfig = {
  url: PAGE_URL,
  dataType: DataType.ELECTION_DATES,
  contentGoal: "An election and its key dates",
};

function read(html: string) {
  const raw = new ManifestExtractorService().extract(html, manifest);
  return new DomainMapperService().map(raw, source);
}

describe("election dates through the pipeline (#1496)", () => {
  it("reads the election, its kind and its registration deadline as calendar days", () => {
    const result = read(page("General Election - November 7, 2028", GENERAL));
    expect(result.items).toEqual([
      {
        name: "General Election",
        kind: "general",
        date: "2028-11-07",
        registrationDeadline: "2028-10-23",
        sourceUrl: PAGE_URL,
      },
    ]);
  });

  it("refuses a page whose table disagrees with its heading", () => {
    const result = read(page("General Election - November 8, 2028", GENERAL));
    expect(result.items).toEqual([]);
    expect(result.errors.join(" ") + result.warnings.join(" ")).toMatch(
      /election day 2028-11-07 disagrees with 2028-11-08/,
    );
  });

  it("refuses a deadline written as a range, never reading its last day", () => {
    const ranged = GENERAL.map(([what, when]): [string, string] =>
      what.includes("register")
        ? [what, "October 9 &ndash; 23, 2028"]
        : [what, when],
    );
    expect(
      read(page("General Election - November 7, 2028", ranged)).items,
    ).toEqual([]);
  });

  it("refuses a page without the registration row", () => {
    const without = GENERAL.filter(([what]) => !what.includes("register"));
    expect(
      read(page("General Election - November 7, 2028", without)).items,
    ).toEqual([]);
  });
});

describe("calendarDayOf", () => {
  it("reads a written date, a footnote mark allowed, or an ISO day", () => {
    expect(calendarDayOf("November 3, 2026")).toBe("2026-11-03");
    expect(calendarDayOf(" July 12, 2026* ")).toBe("2026-07-12");
    expect(calendarDayOf("2028-03-07")).toBe("2028-03-07");
  });

  it("refuses a range, an impossible day and anything else", () => {
    expect(calendarDayOf("October 5 – November 3, 2026")).toBeNull();
    expect(calendarDayOf("February 30, 2028")).toBeNull();
    expect(calendarDayOf("2028-02-30")).toBeNull();
    expect(calendarDayOf("Smarch 1, 2028")).toBeNull();
  });
});
