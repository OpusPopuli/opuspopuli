import {
  byName,
  countyHref,
  countyLabel,
  filterByName,
  foldForSearch,
} from "@/lib/region/counties";

describe("county helpers (#1476)", () => {
  it("links to the county page by FIPS", () => {
    expect(countyHref("06097")).toBe("/region/county?fips=06097");
  });

  it("folds case, accents and surrounding space for search", () => {
    expect(foldForSearch("  San José ")).toBe("san jose");
  });

  describe("filterByName", () => {
    const items = [
      { name: "San Benito County" },
      { name: "Sonoma County" },
      { name: "Santa Clara County" },
    ];

    it("matches anywhere in the name, ignoring case", () => {
      expect(filterByName(items, "SAN").map((i) => i.name)).toEqual([
        "San Benito County",
        "Santa Clara County",
      ]);
    });

    it("matches without accents on either side", () => {
      expect(filterByName([{ name: "Peñasco" }], "penas")).toHaveLength(1);
    });

    it("returns everything, as a copy, for an empty query", () => {
      const all = filterByName(items, "  ");
      expect(all).toEqual(items);
      expect(all).not.toBe(items);
    });

    it("returns nothing when nothing matches", () => {
      expect(filterByName(items, "zzz")).toEqual([]);
    });
  });

  it("sorts alphabetically without mutating the input", () => {
    const items = [{ name: "Yolo" }, { name: "alpine" }, { name: "Butte" }];
    expect(byName(items, "en").map((i) => i.name)).toEqual([
      "alpine",
      "Butte",
      "Yolo",
    ]);
    expect(items[0].name).toBe("Yolo");
  });

  describe("countyLabel", () => {
    const spanish = (base: string) => `Condado de ${base}`;

    it("applies the pattern to a name ending in County", () => {
      expect(countyLabel("Sonoma County", spanish)).toBe("Condado de Sonoma");
    });

    it("leaves any other name as it is", () => {
      expect(countyLabel("San Francisco", spanish)).toBe("San Francisco");
    });
  });
});
