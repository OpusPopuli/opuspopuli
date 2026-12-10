import { fetchInitiativeRules } from "@/lib/server/initiative";

const LAW = {
  citation: "Example Elections Code §100",
  url: "https://law.example.gov/100",
  share: 0.1,
  specialElectionShare: 0.2,
  denominator: "GOVERNOR_VOTES",
};

const reading = (data: unknown) => jest.fn().mockResolvedValue(data);

describe("fetchInitiativeRules (#1559)", () => {
  it("reads the county rule with its year, and the state's figures", async () => {
    const statewide = { statuteSignatures: 546_651 };
    const rules = await fetchInitiativeRules(
      reading({
        statewideInitiative: statewide,
        countyThresholds: [{ gubernatorialYear: 2022, legalBasis: LAW }],
      }),
    );

    expect(rules.county).toEqual({ ...LAW, year: 2022 });
    expect(rules.statewide).toBe(statewide);
  });

  it("states no county rule without a share, or with a link that isn't https", async () => {
    for (const legalBasis of [
      { ...LAW, share: null },
      { ...LAW, url: "mailto:law@example.gov" },
      null,
    ]) {
      const rules = await fetchInitiativeRules(
        reading({
          statewideInitiative: null,
          countyThresholds: [{ gubernatorialYear: 2022, legalBasis }],
        }),
      );
      expect(rules.county).toBeNull();
    }
  });

  it("gives no rules when the read fails, so the page says what it can", async () => {
    expect(await fetchInitiativeRules(reading(null))).toEqual({
      county: null,
      statewide: null,
    });
  });
});
