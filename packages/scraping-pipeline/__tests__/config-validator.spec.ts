import { ConfigValidator } from "../src/validation/config-validator";
import { DataType } from "@opuspopuli/common";
import type {
  DataSourceConfig,
  DeclarativeRegionConfig,
} from "@opuspopuli/common";

function createValidConfig(
  overrides?: Partial<DeclarativeRegionConfig>,
): DeclarativeRegionConfig {
  return {
    regionId: "california",
    regionName: "California",
    description: "California civic data",
    timezone: "America/Los_Angeles",
    dataSources: [
      {
        url: "https://www.sos.ca.gov/elections/ballot-measures",
        dataType: DataType.PROPOSITIONS,
        contentGoal:
          "Extract qualified ballot measures with ID, title, summary",
      },
    ],
    ...overrides,
  };
}

describe("ConfigValidator", () => {
  describe("valid configs", () => {
    it("should accept a minimal valid config", () => {
      const result = ConfigValidator.validate(createValidConfig());
      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });

    it("should accept a config with all optional fields", () => {
      const result = ConfigValidator.validate(
        createValidConfig({
          rateLimit: { requestsPerSecond: 2, burstSize: 5 },
          cacheTtlMs: 900000,
          requestTimeoutMs: 30000,
          dataSources: [
            {
              url: "https://www.sos.ca.gov/elections",
              dataType: DataType.PROPOSITIONS,
              contentGoal: "Extract ballot measures with full details",
              category: "State",
              hints: ["Measures are grouped by election date"],
              rateLimitOverride: 0.5,
            },
          ],
        }),
      );
      expect(result.valid).toBe(true);
    });

    it("should accept multiple data sources", () => {
      const result = ConfigValidator.validate(
        createValidConfig({
          dataSources: [
            {
              url: "https://www.sos.ca.gov/elections",
              dataType: DataType.PROPOSITIONS,
              contentGoal: "Extract ballot measures from SoS",
            },
            {
              url: "https://www.assembly.ca.gov/members",
              dataType: DataType.REPRESENTATIVES,
              contentGoal: "Extract assembly members from official directory",
              category: "Assembly",
            },
            {
              url: "https://www.senate.ca.gov/senators",
              dataType: DataType.REPRESENTATIVES,
              contentGoal: "Extract senators from official directory",
              category: "Senate",
            },
          ],
        }),
      );
      expect(result.valid).toBe(true);
    });
  });

  // #1600: what we can't read is declared, with a reason from a fixed list.
  describe("unavailable sources and gaps (#1600)", () => {
    const withSource = (extra: Partial<DataSourceConfig>) =>
      createValidConfig({
        dataSources: [
          {
            url: "https://netfile.com/public/landing/SON/campaign",
            dataType: DataType.CAMPAIGN_FINANCE,
            contentGoal: "Campaign disclosure filings for the county",
            ...extra,
          },
        ],
      });

    it("accepts a source declared unavailable with a known reason", () => {
      const result = ConfigValidator.validate(
        withSource({
          unavailable: { reason: "browser-check", checkedOn: "2026-12-17" },
        }),
      );
      expect(result.valid).toBe(true);
    });

    it("accepts gaps on a readable source", () => {
      const result = ConfigValidator.validate(
        withSource({
          gaps: [
            {
              field: "upcomingMeetings",
              reason: "login-required",
              checkedOn: "2026-12-19",
            },
          ],
        }),
      );
      expect(result.valid).toBe(true);
    });

    it("accepts a publisher with an https page", () => {
      const result = ConfigValidator.validate(
        withSource({
          publisher: {
            name: "Sonoma County Registrar of Voters (NetFile)",
            url: "https://netfile.com/public/landing/SON/campaign",
          },
        }),
      );
      expect(result.valid).toBe(true);
    });

    it("rejects a publisher page that is not https", () => {
      const result = ConfigValidator.validate(
        withSource({
          publisher: { name: "County", url: "http://example.gov/" },
        }),
      );
      expect(result.valid).toBe(false);
    });

    it("rejects a reason outside the fixed list", () => {
      const result = ConfigValidator.validate(
        withSource({
          unavailable: {
            reason: "blocked by the county" as never,
            checkedOn: "2026-12-17",
          },
        }),
      );
      expect(result.valid).toBe(false);
    });

    it("rejects a checkedOn that is not a calendar day", () => {
      const result = ConfigValidator.validate(
        withSource({
          unavailable: { reason: "browser-check", checkedOn: "Dec 17" },
        }),
      );
      expect(result.valid).toBe(false);
    });
  });

  describe("invalid configs", () => {
    it("rejects a misspelt region timezone", () => {
      const result = ConfigValidator.validate(
        createValidConfig({ timezone: "America/LosAngeles" }),
      );
      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.path === "timezone")).toBe(true);
    });

    it("rejects a misspelt source timezone and an unreadable date offset", () => {
      const config = createValidConfig();
      config.dataSources[0] = {
        ...config.dataSources[0],
        timezone: "Pacific Time",
        dateQueryParams: { endDate: "60 days" },
      };
      const paths = ConfigValidator.validate(config).errors.map((e) => e.path);
      expect(paths).toEqual(
        expect.arrayContaining([
          "dataSources.0.timezone",
          "dataSources.0.dateQueryParams.endDate",
        ]),
      );
    });

    it.each([
      ["a pdf source", { sourceType: "pdf" as const }],
      [
        "a link-discovery hub",
        {
          linkDiscovery: {
            steps: [],
          } as unknown as DataSourceConfig["linkDiscovery"],
        },
      ],
    ])(
      "rejects a date window on %s, which would never apply it",
      (_l, extra) => {
        const config = createValidConfig();
        config.dataSources[0] = {
          ...config.dataSources[0],
          ...extra,
          dateQueryParams: { endDate: "+60d" },
        };
        const result = ConfigValidator.validate(config);
        expect(result.errors.map((e) => e.path)).toContain(
          "dataSources[0].dateQueryParams",
        );
      },
    );

    it("accepts a valid source timezone and date window", () => {
      const config = createValidConfig();
      config.dataSources[0] = {
        ...config.dataSources[0],
        timezone: "America/New_York",
        dateQueryParams: { startDate: "-30d", endDate: "+60d" },
      };
      expect(ConfigValidator.validate(config).valid).toBe(true);
    });

    it("should reject empty regionId", () => {
      const result = ConfigValidator.validate(
        createValidConfig({ regionId: "" }),
      );
      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.path === "regionId")).toBe(true);
    });

    it("should reject regionId with uppercase", () => {
      const result = ConfigValidator.validate(
        createValidConfig({ regionId: "California" }),
      );
      expect(result.valid).toBe(false);
    });

    it("should reject regionId starting with number", () => {
      const result = ConfigValidator.validate(
        createValidConfig({ regionId: "1california" }),
      );
      expect(result.valid).toBe(false);
    });

    it("should reject empty dataSources", () => {
      const result = ConfigValidator.validate(
        createValidConfig({ dataSources: [] }),
      );
      expect(result.valid).toBe(false);
      expect(
        result.errors.some((e) => e.message.includes("At least one")),
      ).toBe(true);
    });

    it("should reject invalid URL", () => {
      const result = ConfigValidator.validate(
        createValidConfig({
          dataSources: [
            {
              url: "not-a-url",
              dataType: DataType.PROPOSITIONS,
              contentGoal: "Some content goal here that is long enough",
            },
          ],
        }),
      );
      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.message.includes("URL"))).toBe(true);
    });

    it("should reject too-short contentGoal", () => {
      const result = ConfigValidator.validate(
        createValidConfig({
          dataSources: [
            {
              url: "https://example.com",
              dataType: DataType.PROPOSITIONS,
              contentGoal: "short",
            },
          ],
        }),
      );
      expect(result.valid).toBe(false);
    });

    it("should reject missing required fields", () => {
      const result = ConfigValidator.validate({});
      expect(result.valid).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
    });
  });

  describe("semantic validations", () => {
    it("should warn about HTTP URLs (not HTTPS)", () => {
      const result = ConfigValidator.validate(
        createValidConfig({
          dataSources: [
            {
              url: "http://www.example.com/page",
              dataType: DataType.PROPOSITIONS,
              contentGoal: "Extract data from this insecure page source",
            },
          ],
        }),
      );
      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.message.includes("HTTPS"))).toBe(true);
    });

    it("should detect duplicate data sources", () => {
      const result = ConfigValidator.validate(
        createValidConfig({
          dataSources: [
            {
              url: "https://example.com/page",
              dataType: DataType.PROPOSITIONS,
              contentGoal: "Extract data from this source page first time",
            },
            {
              url: "https://example.com/page",
              dataType: DataType.PROPOSITIONS,
              contentGoal: "Extract data from this source page second time",
            },
          ],
        }),
      );
      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.message.includes("Duplicate"))).toBe(
        true,
      );
    });

    it("should allow same URL with different data types", () => {
      const result = ConfigValidator.validate(
        createValidConfig({
          dataSources: [
            {
              url: "https://example.com/page",
              dataType: DataType.PROPOSITIONS,
              contentGoal: "Extract propositions from this shared page",
            },
            {
              url: "https://example.com/page",
              dataType: DataType.MEETINGS,
              contentGoal: "Extract meetings from this shared page also",
            },
          ],
        }),
      );
      expect(result.valid).toBe(true);
    });

    it("should allow same URL+dataType with different categories", () => {
      const result = ConfigValidator.validate(
        createValidConfig({
          dataSources: [
            {
              url: "https://example.com/reps",
              dataType: DataType.REPRESENTATIVES,
              contentGoal: "Extract assembly members from directory page",
              category: "Assembly",
            },
            {
              url: "https://example.com/reps",
              dataType: DataType.REPRESENTATIVES,
              contentGoal: "Extract senate members from directory page also",
              category: "Senate",
            },
          ],
        }),
      );
      expect(result.valid).toBe(true);
    });
  });
});
