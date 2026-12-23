import { bioBlocks, isBioSubheading } from "@/lib/region/bio";

describe("isBioSubheading (#1617)", () => {
  it("reads a short line with no closing punctuation as a subheading", () => {
    expect(isBioSubheading("Community Leadership")).toBe(true);
    expect(isBioSubheading("Organic Farmer & Small Business Owner")).toBe(true);
  });

  it("reads a sentence, or a line ending in punctuation, as prose", () => {
    expect(isBioSubheading("She was elected in 2020.")).toBe(false);
    expect(isBioSubheading("Lynda has served the community:")).toBe(false);
    expect(
      isBioSubheading(
        "A longtime labor and community leader who has spent twenty years organising",
      ),
    ).toBe(false);
  });

  it("never reads a list item as a subheading", () => {
    expect(isBioSubheading("• Governmental transparency")).toBe(false);
  });
});

describe("bioBlocks (#1617)", () => {
  it("gathers each run of list items into one list", () => {
    expect(
      bioBlocks(
        "Skills\n\nShe brings:\n\n• Transparency\n\n• Foresight\n\nShe farms.\n\n• Goats",
      ),
    ).toEqual([
      { kind: "paragraph", text: "Skills", subheading: true },
      { kind: "paragraph", text: "She brings:", subheading: false },
      { kind: "list", items: ["Transparency", "Foresight"] },
      { kind: "paragraph", text: "She farms.", subheading: false },
      { kind: "list", items: ["Goats"] },
    ]);
  });

  it("skips empty paragraphs and extra blank lines", () => {
    expect(bioBlocks("\n\nA.\n\n\n\n  \n\nB.")).toEqual([
      { kind: "paragraph", text: "A.", subheading: false },
      { kind: "paragraph", text: "B.", subheading: false },
    ]);
  });
});
