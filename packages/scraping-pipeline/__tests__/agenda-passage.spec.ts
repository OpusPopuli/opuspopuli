import type { Meeting, PublicCommentConfig } from "@opuspopuli/common";
import {
  agendaPassage,
  MAX_AGENDAS_PER_RUN,
  MAX_PASSAGE_CHARS,
  readPublicComment,
  rejoin,
  withPublicComment,
  type AgendaReader,
} from "../src/handlers/agenda-passage";
import type { DataSourceConfig, ExtractionResult } from "@opuspopuli/common";

/**
 * A synthetic agenda shaped like a real one: the passage's lines wrapped at
 * the page width, a page break in the middle of it (footer, pdf-parse's
 * page marker, running header), numbered ways to take part, and the next
 * section after it.
 */
const AGENDA = [
  "EXAMPLE COUNTY BOARD OF SUPERVISORS AGENDA",
  "PUBLIC COMMENT: Public comment may be made in person in the Board Chambers or live through the webinar. Webinar",
  "registration is recommended. Time for each speaker is set by the Chair based on the agenda and the number",
  "of speakers. Comments may also be submitted in writing before the meeting to",
  "clerk@county.example.gov.",
  "Members of the public may take part in one of the following ways:",
  "1. WATCH LIVESTREAM:",
  "https://meetings.example.gov/calendar",
  "Once the meeting has started, click the In Progress link.",
  "2. JOIN THE WEBINAR:",
  "Registration Link: https://webinar.example.com/register/abc123",
  "Enter meeting ID: 111 222 333",
  "Page 1 of 9",
  "",
  "-- 1 of 9 --",
  "",
  "Board of Supervisors \tAgenda \tJanuary 5, 2027",
  "3. ATTEND IN PERSON: Members of the public may attend in the Board Chambers at 1 Example Plaza, Room 100,",
  "Example City.",
  "AGENDAS AND MATERIALS: Agendas are available online.",
].join("\n");

const CONFIG: PublicCommentConfig = {
  from: "PUBLIC COMMENT:",
  to: "AGENDAS AND MATERIALS:",
  language: "en",
  dropLines: ["Page \\d+ of \\d+", "Board of Supervisors Agenda .+"],
};

describe("agendaPassage (#1495)", () => {
  it("takes the passage word for word, page furniture dropped, wrapped lines rejoined", () => {
    expect(agendaPassage(AGENDA, CONFIG)?.split("\n")).toEqual([
      "PUBLIC COMMENT: Public comment may be made in person in the Board Chambers or live through the webinar. Webinar registration is recommended. Time for each speaker is set by the Chair based on the agenda and the number of speakers. Comments may also be submitted in writing before the meeting to clerk@county.example.gov.",
      "Members of the public may take part in one of the following ways:",
      "1. WATCH LIVESTREAM:",
      "https://meetings.example.gov/calendar",
      "Once the meeting has started, click the In Progress link.",
      "2. JOIN THE WEBINAR:",
      "Registration Link: https://webinar.example.com/register/abc123",
      "Enter meeting ID: 111 222 333",
      "3. ATTEND IN PERSON: Members of the public may attend in the Board Chambers at 1 Example Plaza, Room 100, Example City.",
    ]);
  });

  it("is null when either label is missing, rather than guessing", () => {
    expect(
      agendaPassage(AGENDA, { ...CONFIG, from: "HOW TO COMMENT:" }),
    ).toBeNull();
    expect(agendaPassage(AGENDA, { ...CONFIG, to: "ADJOURNMENT" })).toBeNull();
  });

  it("looks for the end only after the start", () => {
    const text = `AGENDAS AND MATERIALS: first\n${AGENDA}`;
    expect(agendaPassage(text, CONFIG)).toMatch(/^PUBLIC COMMENT:/);
  });

  it("is null for a passage too long to be the one meant", () => {
    const long = `PUBLIC COMMENT: ${"word ".repeat(MAX_PASSAGE_CHARS)}\nAGENDAS AND MATERIALS:`;
    expect(agendaPassage(long, CONFIG)).toBeNull();
  });

  it("matches a drop pattern against the whole line, not part of it", () => {
    const text =
      "PUBLIC COMMENT: Speak in person.\nSee Page 2 of 9 for details.\nAGENDAS AND MATERIALS:";
    expect(agendaPassage(text, CONFIG)).toBe(
      "PUBLIC COMMENT: Speak in person.\nSee Page 2 of 9 for details.",
    );
  });
});

describe("rejoin", () => {
  it("joins the rest of a link the layout wrapped, with no space", () => {
    expect(
      rejoin([
        "Registration Link: https://webinar.example.com/register/WN_abc",
        "DEF_ghi",
        "Enter meeting ID: 111 222 333",
      ]),
    ).toEqual([
      "Registration Link: https://webinar.example.com/register/WN_abcDEF_ghi",
      "Enter meeting ID: 111 222 333",
    ]);
  });

  it("starts each lettered item on its own line", () => {
    expect(
      rejoin(["Comment one of these ways:", "a. by email", "b. in person"]),
    ).toEqual(["Comment one of these ways:", "a. by email", "b. in person"]);
  });

  it("measures the page's width without the links, which run as long as they run", () => {
    expect(
      rejoin([
        "https://meetings.example.gov/a/very/long/path/that/runs/much/longer/than/any/sentence/line",
        "Members of the public may attend in the Board",
        "Chambers.",
      ]),
    ).toEqual([
      "https://meetings.example.gov/a/very/long/path/that/runs/much/longer/than/any/sentence/line",
      "Members of the public may attend in the Board Chambers.",
    ]);
  });

  const FULL_WIDTH =
    "A line that runs the full width of the page, as the layout wraps them.";

  it("keeps short lines as they are", () => {
    expect(
      rejoin([
        FULL_WIDTH,
        "and ends.",
        "Enter meeting ID: 1",
        "Enter password: 2",
      ]),
    ).toEqual([
      `${FULL_WIDTH} and ends.`,
      "Enter meeting ID: 1",
      "Enter password: 2",
    ]);
  });

  it("carries a sentence over a short line ending mid-sentence", () => {
    expect(
      rejoin([FULL_WIDTH, "Comments go to", "clerk@county.example.gov."]),
    ).toEqual([FULL_WIDTH, "Comments go to clerk@county.example.gov."]);
  });

  it("keeps a link on its own line, and the line after it", () => {
    expect(
      rejoin([
        FULL_WIDTH,
        "https://meetings.example.gov/a-long-path-to-the-calendar",
        "then click",
      ]),
    ).toEqual([
      FULL_WIDTH,
      "https://meetings.example.gov/a-long-path-to-the-calendar",
      "then click",
    ]);
  });

  it("is empty for no lines", () => {
    expect(rejoin([])).toEqual([]);
  });
});

describe("readPublicComment (#1495)", () => {
  const NOW = new Date("2027-01-01T12:00:00Z");
  const meeting = (
    externalId: string,
    scheduledAt: string,
    agendaUrl?: string,
  ): Meeting => ({
    externalId,
    title: `Board — ${externalId}`,
    body: "Board of Supervisors",
    scheduledAt: new Date(scheduledAt),
    ...(agendaUrl && { agendaUrl }),
  });
  const reader = (
    pages: Record<string, string | Error>,
  ): AgendaReader & { fetchPdfText: jest.Mock } => ({
    fetchPdfText: jest.fn(async (url: string) => {
      const page = pages[url];
      if (page instanceof Error) throw page;
      return { text: page, sourceVersionId: `sv-${url.slice(-1)}` };
    }),
  });

  it("sets each upcoming meeting's passage from its own agenda, archived", async () => {
    const next = meeting("next", "2027-01-05T17:00:00Z", "https://a.example/1");
    const read = reader({ "https://a.example/1": AGENDA });
    const warnings = await readPublicComment([next], CONFIG, read, {
      regionId: "example",
      executionId: "run-1",
      now: NOW,
    });
    expect(warnings).toEqual([]);
    expect(next.publicComment).toEqual({
      text: expect.stringMatching(/^PUBLIC COMMENT:/),
      retrievedAt: NOW,
      sourceVersionId: "sv-1",
    });
    expect(read.fetchPdfText).toHaveBeenCalledWith("https://a.example/1", {
      archive: {
        regionId: "example",
        dataType: "meetings",
        executionId: "run-1",
      },
    });
  });

  it("reads no agenda for a past meeting, or one without an agenda", async () => {
    const past = meeting("past", "2026-12-15T17:00:00Z", "https://a.example/1");
    const none = meeting("none", "2027-01-05T17:00:00Z");
    const read = reader({});
    await readPublicComment([past, none], CONFIG, read, {
      regionId: "example",
      now: NOW,
    });
    expect(read.fetchPdfText).not.toHaveBeenCalled();
    expect(past.publicComment).toBeUndefined();
    expect(none.publicComment).toBeUndefined();
  });

  it("clears and reports an agenda that no longer holds the passage", async () => {
    const next = meeting("next", "2027-01-05T17:00:00Z", "https://a.example/2");
    const warnings = await readPublicComment(
      [next],
      CONFIG,
      reader({ "https://a.example/2": "A different agenda layout" }),
      { regionId: "example", now: NOW },
    );
    expect(next.publicComment).toBeNull();
    expect(warnings).toEqual([
      expect.stringContaining(
        'has no "PUBLIC COMMENT:" … "AGENDAS AND MATERIALS:" passage',
      ),
    ]);
  });

  it("clears and reports an agenda that couldn't be read: nothing unconfirmed is kept", async () => {
    const next = meeting("next", "2027-01-05T17:00:00Z", "https://a.example/3");
    const warnings = await readPublicComment(
      [next],
      CONFIG,
      reader({ "https://a.example/3": new Error("HTTP 503") }),
      { regionId: "example", now: NOW },
    );
    expect(next.publicComment).toBeNull();
    expect(warnings).toEqual([
      expect.stringContaining(
        "couldn't be read (HTTP 503); no instructions are shown",
      ),
    ]);
  });

  it("reads no agenda when a drop pattern doesn't compile, and says so once", async () => {
    const next = meeting("next", "2027-01-05T17:00:00Z", "https://a.example/1");
    const read = reader({ "https://a.example/1": AGENDA });
    const warnings = await readPublicComment(
      [next],
      { ...CONFIG, dropLines: ["Page (\\d+"] },
      read,
      { regionId: "example", now: NOW },
    );
    expect(read.fetchPdfText).not.toHaveBeenCalled();
    expect(next.publicComment).toBeUndefined();
    expect(warnings).toEqual([expect.stringContaining("doesn't compile")]);
  });

  it(`reads at most ${MAX_AGENDAS_PER_RUN} agendas a run, the soonest first`, async () => {
    const meetings = Array.from({ length: MAX_AGENDAS_PER_RUN + 2 }, (_, i) =>
      meeting(
        `m${i}`,
        `2027-02-${String(28 - i).padStart(2, "0")}T17:00:00Z`,
        `https://a.example/${i}`,
      ),
    );
    const read: AgendaReader & { fetchPdfText: jest.Mock } = {
      fetchPdfText: jest.fn(async () => ({ text: AGENDA })),
    };
    await readPublicComment(meetings, CONFIG, read, {
      regionId: "example",
      now: NOW,
    });
    expect(read.fetchPdfText).toHaveBeenCalledTimes(MAX_AGENDAS_PER_RUN);
    expect(read.fetchPdfText.mock.calls[0][0]).toBe(
      `https://a.example/${MAX_AGENDAS_PER_RUN + 1}`,
    );
  });
});

describe("withPublicComment (#1495)", () => {
  const NOW = new Date("2027-01-01T12:00:00Z");
  const SOURCE: DataSourceConfig = {
    url: "https://meetings.example.gov/events",
    dataType: "meetings" as DataSourceConfig["dataType"],
    contentGoal: "meetings",
    publicComment: CONFIG,
  };
  const result = (
    more: Partial<ExtractionResult<Meeting>> = {},
  ): ExtractionResult<Meeting> => ({
    items: [
      {
        externalId: "next",
        title: "Board — next",
        body: "Board of Supervisors",
        scheduledAt: new Date("2027-01-05T17:00:00Z"),
        agendaUrl: "https://a.example/1",
      },
    ],
    manifestVersion: 0,
    success: true,
    warnings: ["an earlier warning"],
    errors: [],
    extractionTimeMs: 1,
    ...more,
  });
  const reader = (
    text: string | Error,
  ): AgendaReader & { fetchPdfText: jest.Mock } => ({
    fetchPdfText: jest.fn(async () => {
      if (text instanceof Error) throw text;
      return { text };
    }),
  });

  it("reads a meetings source's agendas under its run, keeping earlier warnings", async () => {
    const read = reader(new Error("HTTP 503"));
    const out = await withPublicComment(
      SOURCE,
      result({ executionId: "run-1" }),
      read,
      {
        regionId: "example",
        now: NOW,
      },
    );
    expect(read.fetchPdfText).toHaveBeenCalledWith("https://a.example/1", {
      archive: {
        regionId: "example",
        dataType: "meetings",
        executionId: "run-1",
      },
    });
    expect(out.warnings).toEqual([
      "an earlier warning",
      expect.stringContaining("couldn't be read (HTTP 503)"),
    ]);
  });

  it("sets each meeting's passage on the result", async () => {
    const out = await withPublicComment(SOURCE, result(), reader(AGENDA), {
      regionId: "example",
      now: NOW,
    });
    expect(out.items[0].publicComment?.text).toMatch(/^PUBLIC COMMENT:/);
  });

  it.each([
    [
      "a source without publicComment",
      { ...SOURCE, publicComment: undefined },
      result(),
    ],
    [
      "a source that isn't meetings",
      { ...SOURCE, dataType: "propositions" as DataSourceConfig["dataType"] },
      result(),
    ],
    ["a run that failed", SOURCE, result({ success: false })],
  ])("returns %s as it was", async (_name, source, before) => {
    const read = reader(AGENDA);
    expect(
      await withPublicComment(source, before, read, {
        regionId: "example",
        now: NOW,
      }),
    ).toBe(before);
    expect(read.fetchPdfText).not.toHaveBeenCalled();
  });
});
