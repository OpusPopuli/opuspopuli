import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stableHash, type DataSourceConfig } from "@opuspopuli/common";
import {
  BULK_MAPPING_VERSION,
  bulkImportKey,
} from "../src/handlers/bulk-import-key";

/**
 * The files that decide what a bulk export line becomes: the line parser, the
 * domain mapper, and the helpers between them (`mapBatchItems`,
 * `inferSourceSystem`, which stamps `sourceSystem`). Whole files, so a
 * reformat trips it too: a false bump costs one full rewrite, and a missed one
 * leaves skipped rows stale with nothing to show it.
 *
 * The download and unzip code is deliberately not pinned. A change there that
 * alters a line's text alters its hash, so the row is rewritten anyway.
 */
const PINNED_FILES = [
  "src/handlers/bulk-line-parser.ts",
  "src/handlers/handler-utils.ts",
  "src/mapping/domain-mapper.service.ts",
  "src/mapping/pubinfo-schemas.ts",
];

/**
 * One entry per mapping version, newest last. When this spec fails, the
 * mapping code changed: add an entry with a NEW version, set
 * `BULK_MAPPING_VERSION` to it, and paste the hashes the failure prints.
 * Never edit an old entry; its version must keep meaning what it meant.
 * One exception: a version that has never left dev may be re-pinned in place
 * when every table whose written shape changed also has a changed source
 * config (so a new import key) or has had its rows deleted. bm1 was re-pinned
 * for F8 on that basis: only S496 and CVR2 changed, their config changed with
 * regions#98, and the migration deleted their old rows
 * (`docs/plans/campaign-finance-phase-b.md`, "F8 built"). It was re-pinned
 * again for the pubinfo bills source (`docs/plans/bills-phase-b.md`, D9):
 * quoteChar, nullToken and lobColumns are opt-in and leave every existing
 * source's rows and line hashes as they were, and the bills mirrors are new
 * tables under a new source config.
 */
const PINS: { version: string; files: Record<string, string> }[] = [
  {
    version: "bm1",
    files: {
      "src/handlers/bulk-line-parser.ts":
        "dc49873dd5d883a4dbd497f4b74d2de6281280a731c4399ad295876fd26c9eb7",
      "src/handlers/handler-utils.ts":
        "fa3e04b485108e6412010fe09f36e8407b3be11556950ffcdd4f3ea5d48d4aec",
      "src/mapping/domain-mapper.service.ts":
        "8cfeb1839a8479149c8a59ed9d057edd83893978caf3d5fa7506bf169898af86",
      "src/mapping/pubinfo-schemas.ts":
        "8c7041aae12b827ce0eb948ae4cda750bc26d6fbc2b591b5432fedd0fae0ac62",
    },
  },
  {
    // The bills derive changed (pinned in the backend); these files did not.
    version: "bm2",
    files: {
      "src/handlers/bulk-line-parser.ts":
        "dc49873dd5d883a4dbd497f4b74d2de6281280a731c4399ad295876fd26c9eb7",
      "src/handlers/handler-utils.ts":
        "fa3e04b485108e6412010fe09f36e8407b3be11556950ffcdd4f3ea5d48d4aec",
      "src/mapping/domain-mapper.service.ts":
        "8cfeb1839a8479149c8a59ed9d057edd83893978caf3d5fa7506bf169898af86",
      "src/mapping/pubinfo-schemas.ts":
        "8c7041aae12b827ce0eb948ae4cda750bc26d6fbc2b591b5432fedd0fae0ac62",
    },
  },
  {
    // Lob text resolved in the parser; an empty entry reads as empty.
    version: "bm3",
    files: {
      "src/handlers/bulk-line-parser.ts":
        "8dd029217b4d9d835cb038afa42e722d5bee785d9d827ba0c36a62f68d75ca2e",
      "src/handlers/handler-utils.ts":
        "fa3e04b485108e6412010fe09f36e8407b3be11556950ffcdd4f3ea5d48d4aec",
      "src/mapping/domain-mapper.service.ts":
        "8cfeb1839a8479149c8a59ed9d057edd83893978caf3d5fa7506bf169898af86",
      "src/mapping/pubinfo-schemas.ts":
        "8c7041aae12b827ce0eb948ae4cda750bc26d6fbc2b591b5432fedd0fae0ac62",
    },
  },
  {
    // The committee hearings table joins the pubinfo schemas.
    version: "bm4",
    files: {
      "src/handlers/bulk-line-parser.ts":
        "8dd029217b4d9d835cb038afa42e722d5bee785d9d827ba0c36a62f68d75ca2e",
      "src/handlers/handler-utils.ts":
        "fa3e04b485108e6412010fe09f36e8407b3be11556950ffcdd4f3ea5d48d4aec",
      "src/mapping/domain-mapper.service.ts":
        "8cfeb1839a8479149c8a59ed9d057edd83893978caf3d5fa7506bf169898af86",
      "src/mapping/pubinfo-schemas.ts":
        "cac375ff0b57e5559161d9cbd4cf221bcbcd2c68976e37116dc8ab40d19bc446",
    },
  },
  {
    // The domain mapper reads election dates (#1496); no bulk table's mapping
    // changed.
    version: "bm5",
    files: {
      "src/handlers/bulk-line-parser.ts":
        "8dd029217b4d9d835cb038afa42e722d5bee785d9d827ba0c36a62f68d75ca2e",
      "src/handlers/handler-utils.ts":
        "fa3e04b485108e6412010fe09f36e8407b3be11556950ffcdd4f3ea5d48d4aec",
      "src/mapping/domain-mapper.service.ts":
        "6a9691f28fa732779a94b6b02f26bf0d5384f1b201cf802e2de8e016e1285aa9",
      "src/mapping/pubinfo-schemas.ts":
        "cac375ff0b57e5559161d9cbd4cf221bcbcd2c68976e37116dc8ab40d19bc446",
    },
  },
  {
    // The domain mapper puts no region in representative ids (#1641); no
    // bulk table's mapping changed.
    version: "bm6",
    files: {
      "src/handlers/bulk-line-parser.ts":
        "8dd029217b4d9d835cb038afa42e722d5bee785d9d827ba0c36a62f68d75ca2e",
      "src/handlers/handler-utils.ts":
        "fa3e04b485108e6412010fe09f36e8407b3be11556950ffcdd4f3ea5d48d4aec",
      "src/mapping/domain-mapper.service.ts":
        "aafc92e9603a1d192423f21eb4d4da215c7e031fbefc9c543c43da33c6ead032",
      "src/mapping/pubinfo-schemas.ts":
        "cac375ff0b57e5559161d9cbd4cf221bcbcd2c68976e37116dc8ab40d19bc446",
    },
  },
];

function hashOf(file: string): string {
  const text = readFileSync(join(__dirname, "..", file), "utf8");
  return createHash("sha256").update(text, "utf8").digest("hex");
}

describe("bulkImportKey (campaign-finance-phase-b.md, D2)", () => {
  const source = {
    url: "https://example.test/export.zip",
    dataType: "campaign_finance",
    sourceType: "bulk_download",
    category: "CAL-ACCESS Contributions",
    bulk: { format: "csv", columnMappings: { CMTE_ID: "committeeId" } },
  } as unknown as DataSourceConfig;

  it("is the same for the same source", () => {
    expect(bulkImportKey({ ...source })).toBe(bulkImportKey(source));
  });

  it("changes when the source's mapping changes", () => {
    const changed = {
      ...source,
      bulk: { format: "csv", columnMappings: { CMTE_ID: "payeeName" } },
    } as unknown as DataSourceConfig;

    expect(bulkImportKey(changed)).not.toBe(bulkImportKey(source));
  });

  it("changes when a bill status map changes, which the derive reads", () => {
    const withMap = (status: "active" | "dead") =>
      ({
        ...source,
        billStatusLifecycle: { "In Floor Process": status },
      }) as unknown as DataSourceConfig;
    expect(bulkImportKey(withMap("active"))).not.toBe(
      bulkImportKey(withMap("dead")),
    );
  });

  it("covers the mapping version, so a bump changes every key", () => {
    expect(bulkImportKey(source)).toBe(
      stableHash({
        mapping: BULK_MAPPING_VERSION,
        dataType: source.dataType,
        category: source.category,
        bulk: source.bulk,
        billStatusLifecycle: null,
      }),
    );
  });
});

describe("BULK_MAPPING_VERSION (campaign-finance-phase-b.md, D2)", () => {
  const latest = PINS[PINS.length - 1];

  it("is the newest pinned version", () => {
    expect(BULK_MAPPING_VERSION).toBe(latest.version);
  });

  it("is bumped whenever the mapping code changes", () => {
    const current = Object.fromEntries(PINNED_FILES.map((f) => [f, hashOf(f)]));

    // A failure here means: bump BULK_MAPPING_VERSION and add a pin. Rows the
    // next sync skips as unchanged would otherwise keep what the OLD code made
    // of their line.
    expect(current).toEqual(latest.files);
  });

  it("never reuses a version", () => {
    const versions = PINS.map((p) => p.version);
    expect(new Set(versions).size).toBe(versions.length);
  });
});
