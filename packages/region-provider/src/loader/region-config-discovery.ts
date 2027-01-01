import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import type { Dirent } from "node:fs";
import type { DeclarativeRegionConfig } from "@opuspopuli/common";
import {
  describeConfigIssues,
  type RegionConfigValidator,
} from "./region-config-validator.js";

/**
 * Shape of a region plugin JSON config file.
 *
 * The outer fields (name, displayName, etc.) map to region_plugins table columns.
 * The `config` field is a full DeclarativeRegionConfig passed to the scraping pipeline.
 */
export interface RegionPluginFile {
  name: string;
  displayName: string;
  description: string;
  version: string;
  config: DeclarativeRegionConfig;
}

/** A config file discovery refused, and every reason it gave. */
export interface RejectedRegionConfig {
  /** Path relative to the regions directory, e.g. california/counties/alpine/alpine.json */
  file: string;
  errors: string[];
}

export interface RegionConfigDiscovery {
  configs: RegionPluginFile[];
  rejected: RejectedRegionConfig[];
}

export interface DiscoverRegionConfigsOptions {
  /** The full check (`ConfigValidator.validate`), run on each file's `config`. */
  validate: RegionConfigValidator;
}

/**
 * Discover and validate region plugin JSON config files from a directory tree.
 *
 * Recursively walks `regionsDir`, collecting every *.json file at any depth.
 * This supports the nested layout introduced with per-state subdirectories and
 * county configs (e.g. regions/california/california.json,
 * regions/california/counties/sonoma/sonoma.json).
 *
 * A bad file is rejected on its own and the rest are returned (#1645). Before,
 * the first malformed file threw, and the caller synced none of them — fixes
 * to every other region included.
 *
 * @returns Both lists empty if the directory doesn't exist or holds no JSON
 */
export async function discoverRegionConfigs(
  regionsDir: string,
  options: DiscoverRegionConfigsOptions,
): Promise<RegionConfigDiscovery> {
  const found: RegionConfigDiscovery = { configs: [], rejected: [] };
  await collectConfigs(regionsDir, regionsDir, options.validate, found);
  return found;
}

async function collectConfigs(
  rootDir: string,
  dir: string,
  validate: RegionConfigValidator,
  found: RegionConfigDiscovery,
): Promise<void> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    // No regions directory at all means no configs. Any other directory we
    // cannot read would drop every config under it with no trace, so it is
    // reported like a bad file.
    const missingRoot =
      dir === rootDir && (error as NodeJS.ErrnoException).code === "ENOENT";
    if (!missingRoot) {
      found.rejected.push({
        file: `${relative(rootDir, dir) || "."}/`,
        errors: [`Cannot read directory: ${(error as Error).message}`],
      });
    }
    return;
  }

  for (const entry of entries) {
    if (entry.isDirectory()) {
      await collectConfigs(rootDir, join(dir, entry.name), validate, found);
    } else if (entry.isFile() && entry.name.endsWith(".json")) {
      const filePath = join(dir, entry.name);
      const relPath = relative(rootDir, filePath);
      try {
        found.configs.push(await readConfigFile(filePath, relPath, validate));
      } catch (error) {
        found.rejected.push({
          file: relPath,
          errors:
            error instanceof RegionConfigRejected
              ? error.errors
              : [(error as Error).message],
        });
      }
    }
  }
}

class RegionConfigRejected extends Error {
  constructor(readonly errors: string[]) {
    super(errors.join("; "));
  }
}

async function readConfigFile(
  filePath: string,
  relPath: string,
  validate: RegionConfigValidator,
): Promise<RegionPluginFile> {
  const raw = await readFile(filePath, "utf-8");

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new TypeError(`Invalid JSON in region config file: ${relPath}`);
  }

  const pluginFile = validateRegionPluginFile(parsed, relPath);
  const result = validate(pluginFile.config);
  if (!result.valid) {
    throw new RegionConfigRejected(describeConfigIssues(result.errors));
  }
  return pluginFile;
}

function validateRegionPluginFile(
  data: unknown,
  fileName: string,
): RegionPluginFile {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new TypeError(`Region config "${fileName}" must be a JSON object`);
  }

  const obj = data as Record<string, unknown>;

  // Validate outer fields
  for (const field of ["name", "displayName", "version"] as const) {
    if (typeof obj[field] !== "string" || (obj[field] as string).length === 0) {
      throw new TypeError(
        `Region config "${fileName}" is missing required field "${field}"`,
      );
    }
  }

  if (typeof obj.description !== "string") {
    throw new TypeError(
      `Region config "${fileName}" is missing required field "description"`,
    );
  }

  // Validate config object
  if (typeof obj.config !== "object" || obj.config === null) {
    throw new TypeError(
      `Region config "${fileName}" is missing required field "config"`,
    );
  }

  const config = obj.config as Record<string, unknown>;

  if (typeof config.regionId !== "string" || config.regionId.length === 0) {
    throw new TypeError(
      `Region config "${fileName}" is missing required field "config.regionId"`,
    );
  }

  if (!Array.isArray(config.dataSources) || config.dataSources.length === 0) {
    throw new TypeError(
      `Region config "${fileName}" must have at least one entry in "config.dataSources"`,
    );
  }

  // Validate each data source
  for (let i = 0; i < config.dataSources.length; i++) {
    const ds = config.dataSources[i] as Record<string, unknown>;
    for (const field of ["url", "dataType", "contentGoal"] as const) {
      if (typeof ds[field] !== "string" || (ds[field] as string).length === 0) {
        throw new TypeError(
          `Region config "${fileName}" dataSources[${i}] is missing required field "${field}"`,
        );
      }
    }
  }

  return {
    name: obj.name as string,
    displayName: obj.displayName as string,
    description: obj.description as string,
    version: obj.version as string,
    config: config as unknown as DeclarativeRegionConfig,
  };
}
