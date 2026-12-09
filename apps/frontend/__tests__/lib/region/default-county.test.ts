import { defaultCountyOf } from "@/lib/region/default-county";

const COUNTIES = [
  { fips: "06097", name: "Sonoma" },
  { fips: "06001", name: "Alameda" },
  { fips: "06003", name: "Alpine" },
];

describe("defaultCountyOf (#1561)", () => {
  it("is the operator's county when it is one of the region's", () => {
    expect(defaultCountyOf(COUNTIES, "06097")).toBe("06097");
  });

  it("is the region's first county by name without one", () => {
    expect(defaultCountyOf(COUNTIES, "")).toBe("06001");
  });

  it("ignores a configured county the region doesn't have", () => {
    expect(defaultCountyOf(COUNTIES, "48201")).toBe("06001");
  });

  it("is null while there are no counties", () => {
    expect(defaultCountyOf([], "06097")).toBeNull();
  });
});
