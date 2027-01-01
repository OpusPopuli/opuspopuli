import { mkdtemp, writeFile, rm, mkdir, chmod } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { discoverRegionConfigs } from "../src/loader/region-config-discovery";
import type { RegionConfigValidator } from "../src/loader/region-config-validator";

const passes: RegionConfigValidator = () => ({ valid: true, errors: [] });

/** Discovery with a validator that accepts everything: the shape checks alone. */
async function discover(dir: string) {
  return (await discoverRegionConfigs(dir, { validate: passes })).configs;
}

/** The one file in `dir` is rejected, with an error containing `message`. */
async function expectRejected(dir: string, message: string) {
  const { configs, rejected } = await discoverRegionConfigs(dir, {
    validate: passes,
  });
  expect(configs).toEqual([]);
  expect(rejected).toHaveLength(1);
  expect(rejected[0].errors.join("\n")).toContain(message);
}

describe("discoverRegionConfigs", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "region-configs-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  const validConfig = {
    name: "test-region",
    displayName: "Test Region",
    description: "A test region",
    version: "1.0.0",
    config: {
      regionId: "test-region",
      regionName: "Test Region",
      description: "A test region",
      timezone: "UTC",
      dataSources: [
        {
          url: "https://example.com/data",
          dataType: "propositions",
          contentGoal: "Extract test data",
        },
      ],
    },
  };

  it("discovers valid JSON files from a directory", async () => {
    await writeFile(
      join(tempDir, "test-region.json"),
      JSON.stringify(validConfig),
    );

    const configs = await discover(tempDir);

    expect(configs).toHaveLength(1);
    expect(configs[0].name).toBe("test-region");
    expect(configs[0].displayName).toBe("Test Region");
    expect(configs[0].version).toBe("1.0.0");
    expect(configs[0].config.regionId).toBe("test-region");
    expect(configs[0].config.dataSources).toHaveLength(1);
  });

  it("discovers multiple JSON files", async () => {
    await writeFile(
      join(tempDir, "region-a.json"),
      JSON.stringify({ ...validConfig, name: "region-a" }),
    );
    await writeFile(
      join(tempDir, "region-b.json"),
      JSON.stringify({ ...validConfig, name: "region-b" }),
    );

    const configs = await discover(tempDir);

    expect(configs).toHaveLength(2);
    const names = configs.map((c) => c.name).sort();
    expect(names).toEqual(["region-a", "region-b"]);
  });

  it("returns empty array for nonexistent directory", async () => {
    const configs = await discover("/nonexistent/path");
    expect(configs).toEqual([]);
  });

  it("returns empty array for empty directory", async () => {
    const configs = await discover(tempDir);
    expect(configs).toEqual([]);
  });

  it("ignores non-JSON files", async () => {
    await writeFile(join(tempDir, "readme.txt"), "not json");
    await writeFile(join(tempDir, "config.yaml"), "yaml: true");
    await writeFile(join(tempDir, "valid.json"), JSON.stringify(validConfig));

    const configs = await discover(tempDir);
    expect(configs).toHaveLength(1);
  });

  it("discovers JSON files in subdirectories", async () => {
    const subDir = join(tempDir, "california");
    await mkdir(subDir, { recursive: true });
    await writeFile(
      join(subDir, "california.json"),
      JSON.stringify({ ...validConfig, name: "california" }),
    );

    const configs = await discover(tempDir);

    expect(configs).toHaveLength(1);
    expect(configs[0].name).toBe("california");
  });

  it("discovers JSON files nested two levels deep (county layout)", async () => {
    const countyDir = join(tempDir, "california", "counties", "sonoma");
    await mkdir(countyDir, { recursive: true });
    await writeFile(
      join(countyDir, "sonoma.json"),
      JSON.stringify({ ...validConfig, name: "california-sonoma" }),
    );

    const configs = await discover(tempDir);

    expect(configs).toHaveLength(1);
    expect(configs[0].name).toBe("california-sonoma");
  });

  it("discovers mixed root-level and nested configs together", async () => {
    // federal.json at root
    await writeFile(
      join(tempDir, "federal.json"),
      JSON.stringify({ ...validConfig, name: "federal" }),
    );
    // california.json one level deep
    const caDir = join(tempDir, "california");
    await mkdir(caDir, { recursive: true });
    await writeFile(
      join(caDir, "california.json"),
      JSON.stringify({ ...validConfig, name: "california" }),
    );
    // county two levels deep
    const countyDir = join(caDir, "counties", "sonoma");
    await mkdir(countyDir, { recursive: true });
    await writeFile(
      join(countyDir, "sonoma.json"),
      JSON.stringify({ ...validConfig, name: "california-sonoma" }),
    );

    const configs = await discover(tempDir);

    expect(configs).toHaveLength(3);
    const names = configs.map((c) => c.name).sort();
    expect(names).toEqual(["california", "california-sonoma", "federal"]);
  });

  it("rejects the file on invalid JSON", async () => {
    await writeFile(join(tempDir, "bad.json"), "{ not valid json }}}");

    await expectRejected(
      tempDir,
      "Invalid JSON in region config file: bad.json",
    );
  });

  it("names the relative path of a rejected file in a subdirectory", async () => {
    const subDir = join(tempDir, "california");
    await mkdir(subDir, { recursive: true });
    await writeFile(join(subDir, "bad.json"), "{ not valid json }}}");

    await expectRejected(tempDir, "california/bad.json");
  });

  it("rejects the file when name is missing", async () => {
    const { name: _, ...noName } = validConfig;
    await writeFile(join(tempDir, "bad.json"), JSON.stringify(noName));

    await expectRejected(tempDir, 'missing required field "name"');
  });

  it("rejects the file when displayName is missing", async () => {
    const { displayName: _, ...noDisplay } = validConfig;
    await writeFile(join(tempDir, "bad.json"), JSON.stringify(noDisplay));

    await expectRejected(tempDir, 'missing required field "displayName"');
  });

  it("rejects the file when version is missing", async () => {
    const { version: _, ...noVersion } = validConfig;
    await writeFile(join(tempDir, "bad.json"), JSON.stringify(noVersion));

    await expectRejected(tempDir, 'missing required field "version"');
  });

  it("rejects the file when description is missing", async () => {
    const { description: _, ...noDesc } = validConfig;
    await writeFile(join(tempDir, "bad.json"), JSON.stringify(noDesc));

    await expectRejected(tempDir, 'missing required field "description"');
  });

  it("rejects the file when config is missing", async () => {
    const { config: _, ...noConfig } = validConfig;
    await writeFile(join(tempDir, "bad.json"), JSON.stringify(noConfig));

    await expectRejected(tempDir, 'missing required field "config"');
  });

  it("rejects the file when config.regionId is missing", async () => {
    const bad = {
      ...validConfig,
      config: { ...validConfig.config, regionId: undefined },
    };
    await writeFile(join(tempDir, "bad.json"), JSON.stringify(bad));

    await expectRejected(tempDir, 'missing required field "config.regionId"');
  });

  it("rejects the file when config.dataSources is empty", async () => {
    const bad = {
      ...validConfig,
      config: { ...validConfig.config, dataSources: [] },
    };
    await writeFile(join(tempDir, "bad.json"), JSON.stringify(bad));

    await expectRejected(
      tempDir,
      'must have at least one entry in "config.dataSources"',
    );
  });

  it("rejects the file when a data source is missing url", async () => {
    const bad = {
      ...validConfig,
      config: {
        ...validConfig.config,
        dataSources: [{ dataType: "propositions", contentGoal: "Extract" }],
      },
    };
    await writeFile(join(tempDir, "bad.json"), JSON.stringify(bad));

    await expectRejected(
      tempDir,
      'dataSources[0] is missing required field "url"',
    );
  });

  it("rejects the file when a data source is missing dataType", async () => {
    const bad = {
      ...validConfig,
      config: {
        ...validConfig.config,
        dataSources: [{ url: "https://example.com", contentGoal: "Extract" }],
      },
    };
    await writeFile(join(tempDir, "bad.json"), JSON.stringify(bad));

    await expectRejected(
      tempDir,
      'dataSources[0] is missing required field "dataType"',
    );
  });

  it("rejects the file when a data source is missing contentGoal", async () => {
    const bad = {
      ...validConfig,
      config: {
        ...validConfig.config,
        dataSources: [{ url: "https://example.com", dataType: "propositions" }],
      },
    };
    await writeFile(join(tempDir, "bad.json"), JSON.stringify(bad));

    await expectRejected(
      tempDir,
      'dataSources[0] is missing required field "contentGoal"',
    );
  });

  it("preserves optional fields in config", async () => {
    const configWithOptionals = {
      ...validConfig,
      config: {
        ...validConfig.config,
        rateLimit: { requestsPerSecond: 2, burstSize: 5 },
        cacheTtlMs: 60000,
        requestTimeoutMs: 15000,
        dataSources: [
          {
            url: "https://example.com",
            dataType: "propositions",
            contentGoal: "Extract data",
            category: "Government",
            hints: ["Look for tables", "Check headers"],
          },
        ],
      },
    };
    await writeFile(
      join(tempDir, "full.json"),
      JSON.stringify(configWithOptionals),
    );

    const configs = await discover(tempDir);

    expect(configs[0].config.rateLimit).toEqual({
      requestsPerSecond: 2,
      burstSize: 5,
    });
    expect(configs[0].config.cacheTtlMs).toBe(60000);
    expect(configs[0].config.dataSources[0].category).toBe("Government");
    expect(configs[0].config.dataSources[0].hints).toEqual([
      "Look for tables",
      "Check headers",
    ]);
  });

  it("rejects the file when root value is not an object", async () => {
    await writeFile(join(tempDir, "bad.json"), JSON.stringify([1, 2, 3]));

    await expectRejected(tempDir, "must be a JSON object");
  });

  describe("one bad file beside good ones (#1645)", () => {
    const good = (name: string) =>
      JSON.stringify({
        ...validConfig,
        name,
        config: { ...validConfig.config, regionId: name },
      });

    it("keeps the good files when one is invalid JSON", async () => {
      await writeFile(join(tempDir, "a-good.json"), good("a-good"));
      await writeFile(join(tempDir, "b-bad.json"), "{ trailing, }");
      await writeFile(join(tempDir, "c-good.json"), good("c-good"));

      const { configs, rejected } = await discoverRegionConfigs(tempDir, {
        validate: passes,
      });

      expect(configs.map((c) => c.name).sort()).toEqual(["a-good", "c-good"]);
      expect(rejected).toEqual([
        {
          file: "b-bad.json",
          errors: ["Invalid JSON in region config file: b-bad.json"],
        },
      ]);
    });

    it("rejects a file the validator fails, naming every issue, and keeps the rest", async () => {
      await writeFile(join(tempDir, "good.json"), good("good"));
      await writeFile(join(tempDir, "bad.json"), good("bad"));
      const validate: RegionConfigValidator = (config) =>
        (config as { regionId: string }).regionId === "bad"
          ? {
              valid: false,
              errors: [
                { path: "dataSources.0.url", message: "Invalid URL format" },
                { path: "", message: "Whole-config issue" },
              ],
            }
          : { valid: true, errors: [] };

      const { configs, rejected } = await discoverRegionConfigs(tempDir, {
        validate,
      });

      expect(configs.map((c) => c.name)).toEqual(["good"]);
      expect(rejected).toEqual([
        {
          file: "bad.json",
          errors: [
            "config.dataSources.0.url: Invalid URL format",
            "config: Whole-config issue",
          ],
        },
      ]);
    });

    it("hands the validator the file's config, not the outer plugin fields", async () => {
      await writeFile(join(tempDir, "one.json"), good("one"));
      const validate = jest.fn<ReturnType<RegionConfigValidator>, [unknown]>(
        () => ({ valid: true, errors: [] }),
      );

      await discoverRegionConfigs(tempDir, { validate });

      expect(validate).toHaveBeenCalledTimes(1);
      expect(validate.mock.calls[0][0]).toEqual({
        ...validConfig.config,
        regionId: "one",
      });
    });

    it("does not run the validator on a file that fails the shape check", async () => {
      const { name: _, ...noName } = validConfig;
      await writeFile(join(tempDir, "bad.json"), JSON.stringify(noName));
      const validate = jest.fn<ReturnType<RegionConfigValidator>, [unknown]>(
        () => ({ valid: true, errors: [] }),
      );

      const { rejected } = await discoverRegionConfigs(tempDir, { validate });

      expect(validate).not.toHaveBeenCalled();
      expect(rejected).toHaveLength(1);
    });

    // Permission bits don't stop root, so these only mean something unprivileged.
    const unprivileged = process.getuid?.() !== 0 ? it : it.skip;

    unprivileged(
      "rejects a file it cannot read and keeps the rest",
      async () => {
        await writeFile(join(tempDir, "good.json"), good("good"));
        const locked = join(tempDir, "locked.json");
        await writeFile(locked, good("locked"));
        await chmod(locked, 0o000);

        try {
          const { configs, rejected } = await discoverRegionConfigs(tempDir, {
            validate: passes,
          });

          expect(configs.map((c) => c.name)).toEqual(["good"]);
          expect(rejected).toHaveLength(1);
          expect(rejected[0].file).toBe("locked.json");
          expect(rejected[0].errors[0]).toContain("EACCES");
        } finally {
          await chmod(locked, 0o644);
        }
      },
    );

    unprivileged(
      "reports a subdirectory it cannot read instead of dropping it silently",
      async () => {
        await writeFile(join(tempDir, "good.json"), good("good"));
        const county = join(tempDir, "california", "counties", "alpine");
        await mkdir(county, { recursive: true });
        await writeFile(join(county, "alpine.json"), good("alpine"));
        await chmod(county, 0o000);

        try {
          const { configs, rejected } = await discoverRegionConfigs(tempDir, {
            validate: passes,
          });

          expect(configs.map((c) => c.name)).toEqual(["good"]);
          expect(rejected).toEqual([
            {
              file: "california/counties/alpine/",
              errors: [expect.stringContaining("Cannot read directory")],
            },
          ]);
        } finally {
          await chmod(county, 0o755);
        }
      },
    );

    it("reports nothing when the regions directory does not exist", async () => {
      const result = await discoverRegionConfigs(join(tempDir, "absent"), {
        validate: passes,
      });

      expect(result).toEqual({ configs: [], rejected: [] });
    });
  });
});
