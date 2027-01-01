/**
 * The full region-config check, passed in rather than imported (#1645).
 *
 * The validator lives in `@opuspopuli/scraping-pipeline` (`ConfigValidator`),
 * which this package deliberately does not depend on — `IPipelineService`
 * exists for the same reason. The host supplies it: discovery takes it as an
 * argument, and `RegionModule.forPlugins` requires it for the plugin loader.
 */
export interface RegionConfigIssue {
  path: string;
  message: string;
}

export interface RegionConfigValidation {
  valid: boolean;
  errors: RegionConfigIssue[];
}

/** `ConfigValidator.validate` has this shape. */
export type RegionConfigValidator = (config: unknown) => RegionConfigValidation;

/** DI token for the validator `PluginLoaderService` runs. */
export const REGION_CONFIG_VALIDATOR = Symbol("REGION_CONFIG_VALIDATOR");

/** One line per issue, each path qualified from the region config's root. */
export function describeConfigIssues(errors: RegionConfigIssue[]): string[] {
  return errors.map((e) =>
    e.path ? `config.${e.path}: ${e.message}` : `config: ${e.message}`,
  );
}
