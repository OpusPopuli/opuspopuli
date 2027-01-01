import "reflect-metadata";
import { PluginLoaderService } from "../src/loader/plugin-loader.service";
import { PluginRegistryService } from "../src/registry/plugin-registry.service";
import type { IRegionPlugin } from "../src/interfaces/plugin.interface";
import { DataType } from "@opuspopuli/common";
import type { IPipelineService } from "../src/declarative/declarative-region-plugin";
import type { RegionConfigValidator } from "../src/loader/region-config-validator";

// Mock NestJS Logger
jest.mock("@nestjs/common", () => ({
  Injectable: () => (target: any) => target,
  Inject: () => () => undefined,
  Logger: jest.fn().mockImplementation(() => ({
    log: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
  })),
}));

// Mock plugin class
class MockRegionPlugin implements IRegionPlugin {
  getName = jest.fn().mockReturnValue("mock");
  getVersion = jest.fn().mockReturnValue("1.0.0");
  getRegionInfo = jest.fn().mockReturnValue({
    id: "mock",
    name: "Mock Region",
    description: "Mock",
    timezone: "UTC",
  });
  getSupportedDataTypes = jest.fn().mockReturnValue([DataType.PROPOSITIONS]);
  fetchPropositions = jest.fn().mockResolvedValue([]);
  fetchMeetings = jest.fn().mockResolvedValue([]);
  fetchRepresentatives = jest.fn().mockResolvedValue([]);
  initialize = jest.fn().mockResolvedValue(undefined);
  healthCheck = jest.fn().mockResolvedValue({
    healthy: true,
    message: "OK",
    lastCheck: new Date(),
  });
  destroy = jest.fn().mockResolvedValue(undefined);
}

describe("PluginLoaderService", () => {
  let loader: PluginLoaderService;
  let registry: PluginRegistryService;
  let pipeline: jest.Mocked<IPipelineService>;
  let validate: jest.Mock<ReturnType<RegionConfigValidator>, [unknown]>;

  beforeEach(() => {
    jest.clearAllMocks();
    registry = new PluginRegistryService();
    validate = jest.fn((_config: unknown) => ({
      valid: true,
      errors: [] as { path: string; message: string }[],
    }));
    loader = new PluginLoaderService(registry, validate);
    pipeline = {
      execute: jest.fn().mockResolvedValue({
        items: [],
        manifestVersion: 1,
        success: true,
        warnings: [],
        errors: [],
        extractionTimeMs: 0,
      }),
      invalidateManifest: jest.fn().mockResolvedValue(0),
    };
  });

  describe("loadPlugin", () => {
    it("should create a DeclarativeRegionPlugin with valid config", async () => {
      const plugin = await loader.loadPlugin(
        {
          name: "california",
          config: {
            regionId: "california",
            regionName: "California",
            description: "CA civic data",
            timezone: "America/Los_Angeles",
            dataSources: [
              {
                url: "https://example.com/props",
                dataType: "propositions",
                contentGoal: "Extract propositions",
              },
            ],
          },
        },
        pipeline,
      );

      expect(plugin).toBeDefined();
      expect(plugin.getName()).toBe("california");
      expect(plugin.getVersion()).toBe("1.0.0-declarative");
      expect(registry.hasActive()).toBe(true);
      expect(registry.getActiveName()).toBe("california");
    });

    it("should throw when pipeline is not available", async () => {
      await expect(
        loader.loadPlugin({
          name: "california",
          config: {
            regionId: "california",
            regionName: "California",
            description: "CA",
            timezone: "America/Los_Angeles",
            dataSources: [],
          },
        }),
      ).rejects.toThrow("ScrapingPipelineService is not available");
    });

    it("should throw when config is missing regionId", async () => {
      await expect(
        loader.loadPlugin(
          {
            name: "bad-config",
            config: {
              regionName: "Bad Config",
            } as any,
          },
          pipeline,
        ),
      ).rejects.toThrow(
        "requires a valid DeclarativeRegionConfig with regionId and dataSources",
      );
    });

    it("should throw when config is missing dataSources", async () => {
      await expect(
        loader.loadPlugin(
          {
            name: "bad-config",
            config: {
              regionId: "test",
            } as any,
          },
          pipeline,
        ),
      ).rejects.toThrow(
        "requires a valid DeclarativeRegionConfig with regionId and dataSources",
      );
    });

    it("should throw when config is undefined", async () => {
      await expect(
        loader.loadPlugin(
          {
            name: "bad-config",
          },
          pipeline,
        ),
      ).rejects.toThrow(
        "requires a valid DeclarativeRegionConfig with regionId and dataSources",
      );
    });
  });

  describe("unloadPlugin", () => {
    it("should unload the active plugin via registry", async () => {
      const plugin = new MockRegionPlugin();
      await registry.register("mock", plugin);

      await loader.unloadPlugin();

      expect(registry.hasActive()).toBe(false);
      expect(plugin.destroy).toHaveBeenCalled();
    });

    it("should not throw when no plugin is loaded", async () => {
      await expect(loader.unloadPlugin()).resolves.not.toThrow();
    });
  });

  describe("loadFederalPlugin", () => {
    const federalConfig: Record<string, unknown> = {
      regionId: "federal",
      regionName: "Federal",
      description: "FEC campaign finance",
      timezone: "America/New_York",
      dataSources: [
        {
          url: "https://api.open.fec.gov/v1/schedules/schedule_a/",
          dataType: "campaign_finance",
          sourceType: "api",
          contentGoal: "Extract contributions",
        },
      ],
    };

    it("should create a DeclarativeRegionPlugin and register via registerFederal", async () => {
      const plugin = await loader.loadFederalPlugin(federalConfig, pipeline);

      expect(plugin).toBeDefined();
      expect(plugin.getName()).toBe("federal");
      expect(plugin.getVersion()).toBe("1.0.0-declarative");
      // Check it's in the federal slot
      expect(registry.getFederal()).toBe(plugin);
    });

    it("should throw if pipeline is not available", async () => {
      await expect(loader.loadFederalPlugin(federalConfig)).rejects.toThrow(
        "ScrapingPipelineService is not available",
      );
    });

    it("should throw if config is missing regionId", async () => {
      await expect(
        loader.loadFederalPlugin({ regionName: "Bad" } as any, pipeline),
      ).rejects.toThrow(
        "requires a valid DeclarativeRegionConfig with regionId and dataSources",
      );
    });

    it("should throw if config is missing dataSources", async () => {
      await expect(
        loader.loadFederalPlugin({ regionId: "federal" } as any, pipeline),
      ).rejects.toThrow(
        "requires a valid DeclarativeRegionConfig with regionId and dataSources",
      );
    });
  });

  describe("the full config check (#1645)", () => {
    const config = {
      regionId: "alpine",
      regionName: "Alpine",
      description: "Alpine County",
      timezone: "America/Los_Angeles",
      dataSources: [
        {
          url: "http://example.com/elections",
          dataType: "propositions",
          contentGoal: "Extract measures",
        },
      ],
    };
    const failing = () => ({
      valid: false,
      errors: [
        {
          path: "dataSources[0].url",
          message: "URL should use HTTPS for data source websites",
        },
        { path: "timezone", message: "Must be an IANA timezone" },
      ],
    });

    it("builds a local plugin only after the config passes, and checks its config", () => {
      const plugin = loader.buildPlugin({ name: "alpine", config }, pipeline);

      expect(plugin.getName()).toBe("alpine");
      expect(validate).toHaveBeenCalledWith(config);
    });

    it("refuses a local plugin whose config fails, naming every issue", () => {
      validate.mockImplementation(failing);

      expect(() =>
        loader.buildPlugin({ name: "alpine", config }, pipeline),
      ).toThrow(
        'Declarative plugin "alpine" has an invalid config: ' +
          "config.dataSources[0].url: URL should use HTTPS for data source websites; " +
          "config.timezone: Must be an IANA timezone",
      );
    });

    it("does not register a local plugin whose config fails", async () => {
      validate.mockImplementation(failing);

      await expect(
        loader.loadPlugin({ name: "alpine", config }, pipeline),
      ).rejects.toThrow("has an invalid config");
      expect(registry.hasActive()).toBe(false);
    });

    it("refuses the federal plugin when its config fails", async () => {
      validate.mockImplementation(failing);

      await expect(
        loader.loadFederalPlugin({ ...config, regionId: "federal" }, pipeline),
      ).rejects.toThrow("Federal plugin has an invalid config");
      expect(validate).toHaveBeenCalledTimes(1);
    });
  });
});
