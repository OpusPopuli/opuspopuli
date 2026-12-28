import "reflect-metadata";
import { PluginRegistryService } from "../src/registry/plugin-registry.service";
import type {
  IRegionPlugin,
  PluginHealth,
} from "../src/interfaces/plugin.interface";
import { DataType } from "@opuspopuli/common";

// Mock NestJS Logger
jest.mock("@nestjs/common", () => ({
  Injectable: () => (target: any) => target,
  Logger: jest.fn().mockImplementation(() => ({
    log: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
  })),
}));

function createMockPlugin(
  overrides?: Partial<Record<keyof IRegionPlugin, jest.Mock>>,
): IRegionPlugin & Record<string, jest.Mock> {
  const mock = {
    getName: jest.fn().mockReturnValue("test-plugin"),
    getVersion: jest.fn().mockReturnValue("1.0.0"),
    getRegionInfo: jest.fn().mockReturnValue({
      id: "test",
      name: "Test Region",
      description: "Test",
      timezone: "UTC",
    }),
    getSupportedDataTypes: jest.fn().mockReturnValue([DataType.PROPOSITIONS]),
    fetchPropositions: jest.fn().mockResolvedValue([]),
    fetchMeetings: jest.fn().mockResolvedValue([]),
    fetchRepresentatives: jest.fn().mockResolvedValue([]),
    initialize: jest.fn().mockResolvedValue(undefined),
    healthCheck: jest.fn().mockResolvedValue({
      healthy: true,
      message: "OK",
      lastCheck: new Date(),
    } satisfies PluginHealth),
    destroy: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  return mock as unknown as IRegionPlugin & Record<string, jest.Mock>;
}

describe("PluginRegistryService", () => {
  let registry: PluginRegistryService;

  beforeEach(() => {
    jest.clearAllMocks();
    registry = new PluginRegistryService();
  });

  describe("register", () => {
    it("should register a plugin and initialize it", async () => {
      const plugin = createMockPlugin();

      await registry.register("test", plugin);

      expect(plugin.initialize).toHaveBeenCalled();
      expect(registry.hasActive()).toBe(true);
      expect(registry.getActive()).toBe(plugin);
    });

    it("should register with config", async () => {
      const plugin = createMockPlugin();
      const config = { apiKey: "test" };

      await registry.register("test", plugin, config);

      expect(plugin.initialize).toHaveBeenCalledWith(config);
    });

    it("should keep both plugins when registering different names", async () => {
      const plugin1 = createMockPlugin();
      const plugin2 = createMockPlugin();

      await registry.register("plugin1", plugin1);
      await registry.register("plugin2", plugin2);

      expect(plugin1.destroy).not.toHaveBeenCalled();
      expect(registry.getLocal("plugin1")).toBe(plugin1);
      expect(registry.getLocal("plugin2")).toBe(plugin2);
      // First registered is still the primary
      expect(registry.getActive()).toBe(plugin1);
      expect(registry.getActiveName()).toBe("plugin1");
    });

    it("should replace existing plugin when registering same name", async () => {
      const plugin1 = createMockPlugin();
      const plugin2 = createMockPlugin();

      await registry.register("same-name", plugin1);
      await registry.register("same-name", plugin2);

      expect(plugin1.destroy).toHaveBeenCalled();
      expect(registry.getActive()).toBe(plugin2);
      expect(registry.getActiveName()).toBe("same-name");
    });

    it("should mark plugin as error if initialize fails", async () => {
      const plugin = createMockPlugin({
        initialize: jest.fn().mockRejectedValue(new Error("Init failed")),
      });

      await expect(registry.register("test", plugin)).rejects.toThrow(
        "Init failed",
      );

      expect(registry.hasActive()).toBe(false);
      expect(registry.getActive()).toBeUndefined();

      const status = registry.getStatus();
      expect(status.pluginStatus).toBe("error");
      expect(status.lastError).toBe("Init failed");
    });
  });

  describe("replaceLocal (S2)", () => {
    it("never shows a reader an empty registry while plugins initialise", async () => {
      // The refresh this replaces emptied the map, then awaited every
      // initialise — a concurrent sync reading in between saw no plugin.
      const old = createMockPlugin();
      await registry.registerLocal("ca", old);
      const seen: boolean[] = [];
      const fresh = createMockPlugin({
        initialize: jest.fn(async () => {
          seen.push(registry.hasActive());
          await new Promise((r) => setTimeout(r, 5));
          seen.push(registry.hasActive());
        }),
      });

      await registry.replaceLocal([{ name: "ca", instance: fresh }]);

      expect(seen).toEqual([true, true]);
      expect(registry.getLocal("ca")).toBe(fresh);
    });

    it("destroys the old plugins only after the new ones are in place", async () => {
      // Captured, then asserted outside: an expect thrown inside destroy()
      // is swallowed by replaceLocal's own try/catch around it.
      let registeredWhileDestroying: IRegionPlugin | undefined;
      const old = createMockPlugin({
        destroy: jest.fn(async () => {
          registeredWhileDestroying = registry.getLocal("ca");
        }),
      });
      const fresh = createMockPlugin();
      await registry.registerLocal("ca", old);

      await registry.replaceLocal([{ name: "ca", instance: fresh }]);

      expect(old.destroy).toHaveBeenCalledTimes(1);
      expect(registeredWhileDestroying).toBe(fresh);
      expect(fresh.destroy).not.toHaveBeenCalled();
    });

    it("drops plugins absent from the new set", async () => {
      await registry.registerLocal("ca", createMockPlugin());
      await registry.registerLocal("sonoma", createMockPlugin());

      await registry.replaceLocal([
        { name: "ca", instance: createMockPlugin() },
      ]);

      expect(registry.getLocal("sonoma")).toBeUndefined();
      expect(registry.getAll().map((p) => p.name)).toEqual(["ca"]);
    });

    it("keeps a plugin that failed to initialise as an error, and falls back when none is active", async () => {
      const broken = createMockPlugin({
        initialize: jest.fn().mockRejectedValue(new Error("bad config")),
      });
      const example = createMockPlugin();

      await registry.replaceLocal([{ name: "ca", instance: broken }], () => ({
        name: "example",
        instance: example,
      }));

      expect(registry.getStatus().lastError).toBe("bad config");
      expect(registry.getLocal()).toBe(example);
    });
  });

  describe("unregister", () => {
    it("should destroy and remove the plugin", async () => {
      const plugin = createMockPlugin();
      await registry.register("test", plugin);

      await registry.unregister();

      expect(plugin.destroy).toHaveBeenCalled();
      expect(registry.hasActive()).toBe(false);
      expect(registry.getActive()).toBeUndefined();
    });

    it("should be safe to call when no plugin is registered", async () => {
      await expect(registry.unregister()).resolves.not.toThrow();
    });

    it("should handle destroy errors gracefully", async () => {
      const plugin = createMockPlugin({
        destroy: jest.fn().mockRejectedValue(new Error("Destroy failed")),
      });
      await registry.register("test", plugin);

      await expect(registry.unregister()).resolves.not.toThrow();
      expect(registry.hasActive()).toBe(false);
    });
  });

  describe("getHealth", () => {
    it("should return health from the active plugin", async () => {
      const plugin = createMockPlugin();
      await registry.register("test", plugin);

      const health = await registry.getHealth();

      expect(health).toBeDefined();
      expect(health!.healthy).toBe(true);
      expect(plugin.healthCheck).toHaveBeenCalled();
    });

    it("should return undefined when no plugin is active", async () => {
      const health = await registry.getHealth();
      expect(health).toBeUndefined();
    });

    it("should return unhealthy if healthCheck throws", async () => {
      const plugin = createMockPlugin({
        healthCheck: jest
          .fn()
          .mockRejectedValue(new Error("Health check failed")),
      });
      await registry.register("test", plugin);

      const health = await registry.getHealth();

      expect(health).toBeDefined();
      expect(health!.healthy).toBe(false);
      expect(health!.message).toBe("Health check failed");
    });
  });

  describe("getStatus", () => {
    it("should return hasPlugin: false when empty", () => {
      const status = registry.getStatus();
      expect(status.hasPlugin).toBe(false);
    });

    it("should return plugin info when active", async () => {
      const plugin = createMockPlugin();
      await registry.register("test", plugin);

      const status = registry.getStatus();
      expect(status.hasPlugin).toBe(true);
      expect(status.pluginName).toBe("test");
      expect(status.pluginStatus).toBe("active");
      expect(status.loadedAt).toBeInstanceOf(Date);
    });
  });

  describe("onModuleDestroy", () => {
    it("should unregister plugin on module destroy", async () => {
      const plugin = createMockPlugin();
      await registry.register("test", plugin);

      await registry.onModuleDestroy();

      expect(plugin.destroy).toHaveBeenCalled();
      expect(registry.hasActive()).toBe(false);
    });

    it("should destroy both federal and local plugins on module destroy", async () => {
      const federalPlugin = createMockPlugin();
      const localPlugin = createMockPlugin();

      await registry.registerFederal("federal", federalPlugin);
      await registry.registerLocal("california", localPlugin);

      await registry.onModuleDestroy();

      expect(federalPlugin.destroy).toHaveBeenCalled();
      expect(localPlugin.destroy).toHaveBeenCalled();
      expect(registry.getFederal()).toBeUndefined();
      expect(registry.getLocal()).toBeUndefined();
    });
  });

  describe("registerFederal", () => {
    it("should register a plugin in the federal slot", async () => {
      const plugin = createMockPlugin();

      await registry.registerFederal("federal", plugin);

      expect(plugin.initialize).toHaveBeenCalled();
      expect(registry.getFederal()).toBe(plugin);
    });

    it("should replace existing federal plugin", async () => {
      const plugin1 = createMockPlugin();
      const plugin2 = createMockPlugin();

      await registry.registerFederal("federal-v1", plugin1);
      await registry.registerFederal("federal-v2", plugin2);

      expect(plugin1.destroy).toHaveBeenCalled();
      expect(registry.getFederal()).toBe(plugin2);
    });

    it("should not affect local plugin slot", async () => {
      const localPlugin = createMockPlugin();
      const federalPlugin = createMockPlugin();

      await registry.registerLocal("california", localPlugin);
      await registry.registerFederal("federal", federalPlugin);

      expect(registry.getLocal()).toBe(localPlugin);
      expect(registry.getFederal()).toBe(federalPlugin);
    });
  });

  describe("getFederal", () => {
    it("should return undefined when no federal plugin registered", () => {
      expect(registry.getFederal()).toBeUndefined();
    });

    it("should return federal plugin instance when registered", async () => {
      const plugin = createMockPlugin();
      await registry.registerFederal("federal", plugin);

      expect(registry.getFederal()).toBe(plugin);
    });
  });

  describe("getStatePlugins (#1638)", () => {
    it("returns federal and the state, not the counties registered beside them", async () => {
      await registry.registerFederal("federal", createMockPlugin());
      await registry.replaceLocal([
        { name: "california", instance: createMockPlugin() },
        {
          name: "california-sonoma",
          instance: createMockPlugin(),
          parentRegionId: "california",
        },
      ]);

      expect(registry.getAll().map((p) => p.name)).toEqual([
        "federal",
        "california",
        "california-sonoma",
      ]);
      expect(registry.getStatePlugins().map((p) => p.name)).toEqual([
        "federal",
        "california",
      ]);
    });

    it("treats a null parent as a state plugin", async () => {
      await registry.replaceLocal([
        {
          name: "california",
          instance: createMockPlugin(),
          parentRegionId: null,
        },
      ]);

      expect(registry.getStatePlugins()[0]).not.toHaveProperty(
        "parentRegionId",
      );
    });
  });

  describe("getAll", () => {
    it("should return both federal and local plugins when both registered", async () => {
      const federalPlugin = createMockPlugin();
      const localPlugin = createMockPlugin();

      await registry.registerFederal("federal", federalPlugin);
      await registry.registerLocal("california", localPlugin);

      const all = registry.getAll();

      expect(all).toHaveLength(2);
      expect(all[0].name).toBe("federal");
      expect(all[0].instance).toBe(federalPlugin);
      expect(all[1].name).toBe("california");
      expect(all[1].instance).toBe(localPlugin);
    });

    it("should return only federal when no local plugin", async () => {
      const federalPlugin = createMockPlugin();
      await registry.registerFederal("federal", federalPlugin);

      const all = registry.getAll();

      expect(all).toHaveLength(1);
      expect(all[0].name).toBe("federal");
    });

    it("should return only local when no federal plugin", async () => {
      const localPlugin = createMockPlugin();
      await registry.registerLocal("california", localPlugin);

      const all = registry.getAll();

      expect(all).toHaveLength(1);
      expect(all[0].name).toBe("california");
    });

    it("should return empty array when no plugins registered", () => {
      const all = registry.getAll();
      expect(all).toHaveLength(0);
    });

    it("should return federal + all local plugins when multiple locals registered", async () => {
      const federalPlugin = createMockPlugin();
      const statePlugin = createMockPlugin();
      const countyPlugin = createMockPlugin();

      await registry.registerFederal("federal", federalPlugin);
      await registry.registerLocal("california", statePlugin);
      await registry.registerLocal("california-sonoma", countyPlugin);

      const all = registry.getAll();

      expect(all).toHaveLength(3);
      expect(all.map((p) => p.name)).toEqual([
        "federal",
        "california",
        "california-sonoma",
      ]);
    });
  });

  describe("getStatus — dual-slot", () => {
    it("should include federal slot info when federal is registered", async () => {
      const federalPlugin = createMockPlugin();
      await registry.registerFederal("federal", federalPlugin);

      const status = registry.getStatus();

      expect(status.federalLoaded).toBe(true);
      expect(status.federalName).toBe("federal");
    });

    it("should report federalLoaded: false when no federal plugin", () => {
      const status = registry.getStatus();

      expect(status.federalLoaded).toBe(false);
      expect(status.federalName).toBeUndefined();
    });

    it("should include both local and federal info", async () => {
      const federalPlugin = createMockPlugin();
      const localPlugin = createMockPlugin();

      await registry.registerFederal("federal", federalPlugin);
      await registry.registerLocal("california", localPlugin);

      const status = registry.getStatus();

      expect(status.hasPlugin).toBe(true);
      expect(status.pluginName).toBe("california");
      expect(status.pluginStatus).toBe("active");
      expect(status.federalLoaded).toBe(true);
      expect(status.federalName).toBe("federal");
    });
  });
});
