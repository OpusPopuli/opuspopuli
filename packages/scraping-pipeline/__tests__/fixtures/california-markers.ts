import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  legislativeDigestMarkersOf,
  titleAndSummaryMarkersOf,
} from "../../src/crawling/document-markers";

/**
 * California's document markers, from its region config as the package ships
 * it (#1560): the parsers are tested under the patterns production runs, so
 * the fixtures prove the config, not a copy of it.
 *
 * `REGION_CONFIGS_DIR` points it at a local checkout, as the region service.
 */
function regionsDir(): string {
  if (process.env.REGION_CONFIGS_DIR) return process.env.REGION_CONFIGS_DIR;
  // Through the package's own export of its configs (`./regions/*`), as
  // installed for region-provider, which declares it.
  const california = require.resolve(
    "@opuspopuli/regions/regions/california/california.json",
    { paths: [join(__dirname, "..", "..", "..", "region-provider")] },
  );
  return dirname(dirname(california));
}

const sources: Record<string, never>[] = JSON.parse(
  readFileSync(join(regionsDir(), "california", "california.json"), "utf8"),
).config.dataSources;

const declared = <T>(key: string): T => {
  const source = sources.find((s) => s[key] !== undefined);
  if (!source) throw new Error(`california.json declares no ${key}`);
  return source[key] as T;
};

export const CALIFORNIA_TITLE_AND_SUMMARY = titleAndSummaryMarkersOf(
  declared("titleAndSummary"),
)!;

export const CALIFORNIA_DIGEST = legislativeDigestMarkersOf(
  declared("legislativeDigest"),
)!;

/** The config blocks themselves, for a test that builds a source. */
export const CALIFORNIA_DIGEST_CONFIG = declared<{
  start: string;
  end: string;
}>("legislativeDigest");
export const CALIFORNIA_TITLE_AND_SUMMARY_CONFIG = declared<{
  preamble: string;
  titlePattern?: string;
}>("titleAndSummary");
