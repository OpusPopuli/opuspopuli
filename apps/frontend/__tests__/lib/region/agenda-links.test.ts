import { agendaParagraphs, agendaParts } from "@/lib/region/agenda-links";

describe("agendaParts (#1495)", () => {
  it("links an https address as it is, and an email address by mailto", () => {
    expect(
      agendaParts(
        "Register at https://webinar.example.com/r/abc or write to clerk@county.example.gov.",
      ),
    ).toEqual([
      { at: 0, kind: "text", text: "Register at " },
      {
        at: 12,
        kind: "link",
        text: "https://webinar.example.com/r/abc",
        href: "https://webinar.example.com/r/abc",
      },
      { at: 45, kind: "text", text: " or write to " },
      {
        at: 58,
        kind: "link",
        text: "clerk@county.example.gov",
        href: "mailto:clerk@county.example.gov",
      },
      { at: 82, kind: "text", text: "." },
    ]);
  });

  it("leaves sentence punctuation out of a link", () => {
    const [, link, rest] = agendaParts("See https://a.example/calendar.aspx.");
    expect(link).toMatchObject({ href: "https://a.example/calendar.aspx" });
    expect(rest).toMatchObject({ kind: "text", text: "." });
  });

  it("leaves an http address, and anything else, as text", () => {
    expect(
      agendaParts("Old site: http://a.example/x, javascript:alert(1)"),
    ).toEqual([
      {
        at: 0,
        kind: "text",
        text: "Old site: http://a.example/x, javascript:alert(1)",
      },
    ]);
  });

  it("is one text part for text with no address, and nothing for none", () => {
    expect(agendaParts("Dial +1 (555) 010 0000")).toHaveLength(1);
    expect(agendaParts("")).toEqual([]);
  });
});

describe("agendaParagraphs", () => {
  it("gives each line with where it starts, skipping blank ones", () => {
    expect(agendaParagraphs("One.\n\nTwo.\nOne.")).toEqual([
      { at: 0, text: "One." },
      { at: 6, text: "Two." },
      { at: 11, text: "One." },
    ]);
  });
});
