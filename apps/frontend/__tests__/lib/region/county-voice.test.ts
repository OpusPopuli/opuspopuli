import type {
  CountyStatistic,
  CountyThreshold,
  LegislativeChamber,
} from "@/lib/graphql/counties";
import {
  countyPopulationOf,
  perSeatOf,
  voiceOf,
} from "@/lib/region/county-voice";

const POPULATION: CountyStatistic = {
  metric: "population",
  value: 484_022,
  marginOfError: null,
  unit: "people",
  vintage: "January 1, 2026",
  asOf: "2026-01-01",
  stateValue: 39_592_978,
  sourceName: "Example Finance Department",
  sourceUrl: "https://finance.example.gov/e1.xlsx",
  retrievedAt: "2026-12-07T00:00:00.000Z",
};

const COUNTY = {
  fips: "06097",
  population: 485_375,
  populationSource: "https://finance.example.gov/e1-2025.xlsx",
  populationAsOf: "2025-01-01",
} as CountyThreshold;

const chamber = (
  type: LegislativeChamber["type"],
  districts: number,
): LegislativeChamber => ({
  type,
  districts,
  sourceName: "Example district map",
  sourceUrl: "https://boundaries.example.gov/legislative",
  retrievedAt: "2026-12-03T00:00:00.000Z",
});

const CHAMBERS = [
  chamber("STATE_ASSEMBLY_DISTRICT", 80),
  chamber("STATE_SENATE_DISTRICT", 40),
];

describe("countyPopulationOf (#1553)", () => {
  it("is the latest population statistic, with its source", () => {
    expect(countyPopulationOf(COUNTY, [POPULATION])).toMatchObject({
      value: 484_022,
      sourceName: "Example Finance Department",
      vintage: "January 1, 2026",
    });
  });

  it("is the threshold's own population without a statistic, only when sourced", () => {
    expect(countyPopulationOf(COUNTY, [])?.value).toBe(485_375);
    expect(
      countyPopulationOf({ ...COUNTY, populationSource: null }, []),
    ).toBeNull();
    expect(countyPopulationOf({ ...COUNTY, population: null }, [])).toBeNull();
  });
});

describe("perSeatOf", () => {
  it("divides the population by the seats, and is null without either", () => {
    const population = countyPopulationOf(COUNTY, [POPULATION]);
    expect(perSeatOf(population, 5)).toBe(96_804);
    expect(perSeatOf(population, 0)).toBeNull();
    expect(perSeatOf(null, 5)).toBeNull();
  });
});

describe("voiceOf (#1553)", () => {
  it("shares the state's population among each chamber's districts, to the thousand", () => {
    const voice = voiceOf(COUNTY, [POPULATION], 5, CHAMBERS);
    expect(voice?.perSeat).toBe(96_804);
    expect(voice?.chambers.map((c) => c.perDistrict)).toEqual([
      495_000, 990_000,
    ]);
  });

  it("says how many times as many people the largest district has, and whose", () => {
    expect(voiceOf(COUNTY, [POPULATION], 5, CHAMBERS)?.times).toEqual({
      chamber: "STATE_SENATE_DISTRICT",
      times: 10,
    });
  });

  it("says nothing of times when it isn't at least twice", () => {
    const big = { ...POPULATION, value: 30_000_000 };
    expect(voiceOf(COUNTY, [big], 5, CHAMBERS)?.times).toBeNull();
  });

  it("shares nothing out without the state's population", () => {
    const voice = voiceOf(
      COUNTY,
      [{ ...POPULATION, stateValue: null }],
      5,
      CHAMBERS,
    );
    expect(voice?.chambers).toEqual([]);
    expect(voice?.times).toBeNull();
    expect(voice?.perSeat).toBe(96_804);
  });

  it("takes the state's population only with the county's own statistic, so they're of one date", () => {
    const voice = voiceOf(COUNTY, [{ ...POPULATION, value: 0 }], 5, CHAMBERS);
    expect(voice?.population.value).toBe(485_375);
    expect(voice?.chambers).toEqual([]);
  });

  it("is nothing without a roster", () => {
    expect(voiceOf(COUNTY, [POPULATION], 0, CHAMBERS)).toBeNull();
  });
});
