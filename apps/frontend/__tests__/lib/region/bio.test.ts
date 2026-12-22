import { isBioSubheading } from "@/lib/region/bio";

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
});
