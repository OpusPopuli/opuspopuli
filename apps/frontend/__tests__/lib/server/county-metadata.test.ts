import { countyMetadata, describeCounty } from "@/lib/server/county-metadata";

const ROWS = {
  countyThresholds: [
    {
      fips: "06097",
      name: "Sonoma County",
      population: 485_375,
      populationSource: "https://census.example/co-est2024.csv",
      signaturesRequired: 19_746,
    },
    {
      fips: "06003",
      name: "Alpine County",
      population: null,
      signaturesRequired: 62,
    },
  ],
};

const reading = (data: unknown) => jest.fn().mockResolvedValue(data);

describe("countyMetadata (#1477)", () => {
  it("titles and describes a county from its public figures", async () => {
    const query = reading(ROWS);
    const meta = await countyMetadata("06097", query);
    expect(meta.title).toBe("Sonoma County");
    expect(meta.description).toBe(
      "19,746 signatures put a measure on the Sonoma County ballot. A county of 485,375 people.",
    );
    expect(meta.alternates?.canonical).toBe("/region/county/06097");
    expect(meta.robots).toBeUndefined();
  });

  it("leaves out a population the record doesn't have", () => {
    expect(describeCounty(ROWS.countyThresholds[1])).not.toMatch(/people/);
  });

  it("leaves out a population without its own source (plan §3)", () => {
    expect(
      describeCounty({ ...ROWS.countyThresholds[0], populationSource: null }),
    ).not.toMatch(/people/);
  });

  it("keeps a malformed code out of the index without a read", async () => {
    const query = reading(ROWS);
    const meta = await countyMetadata("sup-1", query);
    expect(query).not.toHaveBeenCalled();
    expect(meta.robots).toEqual({ index: false, follow: true });
  });

  it("keeps a code no county has out of the index", async () => {
    const meta = await countyMetadata("99999", reading(ROWS));
    expect(meta.robots).toEqual({ index: false, follow: true });
  });

  it("stays indexable on a failed read, which is transient", async () => {
    const meta = await countyMetadata("06097", reading(null));
    expect(meta.title).toBe("County");
    expect(meta.robots).toBeUndefined();
  });
});
