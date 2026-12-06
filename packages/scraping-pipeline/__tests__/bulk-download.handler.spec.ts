import { createHash } from "node:crypto";
import { existsSync, type ReadStream } from "node:fs";
import { readdir, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BulkDownloadHandler } from "../src/handlers/bulk-download.handler";
import { bulkImportKey } from "../src/handlers/bulk-import-key";
import type { DomainMapperService } from "../src/mapping/domain-mapper.service";
import { ExecutionTrackerService } from "../src/pipeline/execution-tracker.service";
import { Readable } from "node:stream";
import {
  DataType,
  createBulkDownloadScope,
  type DataSourceConfig,
  type BulkDownloadConfig,
} from "@opuspopuli/common";

// Mock NestJS decorators
jest.mock("@nestjs/common", () => ({
  Injectable: () => (target: any) => target,
  Logger: jest.fn().mockImplementation(() => ({
    log: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
  })),
}));

// yauzl is NOT mocked — the ZIP integration tests use real yauzl extraction

function createSource(
  overrides: Partial<DataSourceConfig> = {},
): DataSourceConfig {
  return {
    url: "https://example.com/data.csv",
    dataType: DataType.CAMPAIGN_FINANCE,
    contentGoal: "Extract campaign finance",
    sourceType: "bulk_download",
    bulk: {
      format: "csv",
      columnMappings: {
        CMTE_ID: "committeeId",
        NAME: "donorName",
        AMOUNT: "amount",
      },
    },
    ...overrides,
  };
}

function createMockMapper(): jest.Mocked<DomainMapperService> {
  return {
    map: jest.fn().mockImplementation((raw, _source) => ({
      items: raw.items,
      manifestVersion: 0,
      success: raw.items.length > 0,
      warnings: raw.warnings,
      errors: raw.errors,
      extractionTimeMs: 1,
    })),
  } as unknown as jest.Mocked<DomainMapperService>;
}

/**
 * Create a mock fetch response with a readable stream body.
 * The new handler uses response.body (stream) instead of arrayBuffer().
 */
function mockStreamResponse(
  content: string,
  ok = true,
  status = 200,
  extraHeaders: Record<string, string> = {},
) {
  const stream = new Readable({
    read() {
      this.push(Buffer.from(content));
      this.push(null);
    },
  });

  return {
    ok,
    status,
    statusText: ok ? "OK" : "Not Found",
    // Real Headers: the handler reads Content-Type off the response, and a
    // fake without them made every test fail for a reason unrelated to what
    // they were asserting.
    headers: new Headers({ "content-type": "text/csv", ...extraHeaders }),
    body: stream,
  };
}

describe("BulkDownloadHandler", () => {
  let handler: BulkDownloadHandler;
  let mapper: jest.Mocked<DomainMapperService>;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    mapper = createMockMapper();
    handler = new BulkDownloadHandler(mapper, null);
    originalFetch = globalThis.fetch;
    globalThis.fetch = jest.fn();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  describe("per-host rate limit (S1)", () => {
    it("waits for the host before downloading", async () => {
      const csv = "CMTE_ID,NAME,AMOUNT\nC001,Jane Doe,500";
      const order: string[] = [];
      const hostSlot = jest.fn(async () => {
        order.push("slot");
      });
      (globalThis.fetch as jest.Mock).mockImplementation(async () => {
        order.push("fetch");
        return mockStreamResponse(csv);
      });
      const limited = new BulkDownloadHandler(mapper, null, null, hostSlot);

      await limited.execute(createSource(), "california");

      expect(hostSlot).toHaveBeenCalledWith("https://example.com/data.csv");
      expect(order.slice(0, 2)).toEqual(["slot", "fetch"]);
    });
  });

  describe("the temp export", () => {
    // The export carries donor names and addresses, so it is written
    // owner-only, deleted on failure, and swept if a killed worker left it.
    const csv = "CMTE_ID,NAME,AMOUNT\nC001,Jane Doe,500";

    async function tempExports(): Promise<string[]> {
      return (await readdir(tmpdir())).filter((n) =>
        n.startsWith("opus-bulk-"),
      );
    }

    it("is readable by its owner only", async () => {
      let mode = 0;
      const archive = {
        archive: jest.fn(async (c: { openStream: () => unknown }) => {
          const stream = c.openStream() as ReadStream;
          mode = (await stat(String(stream.path))).mode & 0o777;
          stream.destroy();
          return undefined;
        }),
      };
      (globalThis.fetch as jest.Mock).mockImplementation(async () =>
        mockStreamResponse(csv),
      );

      await new BulkDownloadHandler(mapper, null, archive).execute(
        createSource(),
        "california",
      );

      expect(mode).toBe(0o600);
    });

    it("is deleted when the download fails partway", async () => {
      const before = await tempExports();
      const body = new Readable({
        read() {
          this.push(Buffer.from("CMTE_ID,NAME\n"));
          this.destroy(new Error("connection reset"));
        },
      });
      (globalThis.fetch as jest.Mock).mockResolvedValue({
        ...mockStreamResponse(csv),
        body,
      });

      const result = await handler.execute(createSource(), "california");

      expect(result.success).toBe(false);
      expect(await tempExports()).toEqual(before);
    });

    it("sweeps exports a killed worker left behind, and keeps live ones", async () => {
      const stale = join(tmpdir(), `opus-bulk-stale-${process.pid}.tmp`);
      const live = join(tmpdir(), `opus-bulk-live-${process.pid}.tmp`);
      await writeFile(stale, "x");
      await writeFile(live, "x");
      const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
      await utimes(stale, threeDaysAgo, threeDaysAgo);
      (globalThis.fetch as jest.Mock).mockImplementation(async () =>
        mockStreamResponse(csv),
      );

      try {
        await handler.execute(createSource(), "california");

        expect(existsSync(stale)).toBe(false);
        expect(existsSync(live)).toBe(true);
      } finally {
        await unlink(stale).catch(() => undefined);
        await unlink(live).catch(() => undefined);
      }
    });
  });

  describe("one download per sync (campaign-finance-phase-b.md, D4)", () => {
    const csv = "CMTE_ID,NAME,AMOUNT\nC001,Jane Doe,500\nC002,John Roe,75";
    let archive: { archive: jest.Mock };
    let archived: string[];

    /** Where the export landed on disk, read off the archive's stream. */
    async function capturePath(candidate: {
      openStream: () => NodeJS.ReadableStream;
    }): Promise<void> {
      const stream = candidate.openStream() as ReadStream;
      archived.push(String(stream.path));
      stream.destroy();
    }

    beforeEach(() => {
      archived = [];
      archive = { archive: jest.fn().mockImplementation(capturePath) };
      handler = new BulkDownloadHandler(mapper, null, archive);
    });

    it("downloads an export once for every source in the scope", async () => {
      (globalThis.fetch as jest.Mock).mockImplementation(async () =>
        mockStreamResponse(csv),
      );
      const scope = createBulkDownloadScope();

      const first = await handler.execute(
        createSource({ category: "one" }),
        "california",
        undefined,
        undefined,
        scope,
      );
      const second = await handler.execute(
        createSource({ category: "two" }),
        "california",
        undefined,
        undefined,
        scope,
      );

      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(archive.archive).toHaveBeenCalledTimes(1);
      expect(first.items).toHaveLength(2);
      expect(second.items).toHaveLength(2);
      await scope.close();
    });

    it("keeps a shared export on disk until the scope closes", async () => {
      (globalThis.fetch as jest.Mock).mockImplementation(async () =>
        mockStreamResponse(csv),
      );
      const scope = createBulkDownloadScope();

      await handler.execute(
        createSource(),
        "california",
        undefined,
        undefined,
        scope,
      );
      expect(existsSync(archived[0])).toBe(true);

      await scope.close();
      expect(existsSync(archived[0])).toBe(false);
    });

    it("deletes an unshared export as soon as its source is done", async () => {
      (globalThis.fetch as jest.Mock).mockImplementation(async () =>
        mockStreamResponse(csv),
      );

      await handler.execute(createSource(), "california");

      expect(archived).toHaveLength(1);
      expect(existsSync(archived[0])).toBe(false);
    });

    it("fails every source sharing a failed download, without fetching again", async () => {
      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse("", false, 503),
      );
      const scope = createBulkDownloadScope();

      const results = [
        await handler.execute(
          createSource({ category: "one" }),
          "california",
          undefined,
          undefined,
          scope,
        ),
        await handler.execute(
          createSource({ category: "two" }),
          "california",
          undefined,
          undefined,
          scope,
        ),
      ];

      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(results.map((r) => r.success)).toEqual([false, false]);
      await scope.close();
    });
  });

  describe("skipping unchanged rows (campaign-finance-phase-b.md, K4)", () => {
    const csv = "CMTE_ID,NAME,AMOUNT\nC001,Jane Doe,500";
    let ledger: {
      lastCompletedKey: jest.Mock;
      recordCompleted: jest.Mock;
      forget: jest.Mock;
    };
    let tracker: jest.Mocked<ExecutionTrackerService>;

    beforeEach(() => {
      (globalThis.fetch as jest.Mock).mockImplementation(async () =>
        mockStreamResponse(csv),
      );
      ledger = {
        lastCompletedKey: jest.fn().mockResolvedValue(undefined),
        recordCompleted: jest.fn().mockResolvedValue(undefined),
        forget: jest.fn().mockResolvedValue(undefined),
      };
      tracker = {
        isEnabled: true,
        startExecution: jest.fn().mockResolvedValue({
          executionId: "exec-1",
          appliedBatches: new Set(),
        }),
        recordBatch: jest.fn().mockResolvedValue(true),
        linkSnapshot: jest.fn().mockResolvedValue(undefined),
        finalizeExecution: jest.fn().mockResolvedValue(undefined),
      } as unknown as jest.Mocked<ExecutionTrackerService>;
      handler = new BulkDownloadHandler(mapper, tracker, null, null, ledger);
    });

    async function contextOfFirstBatch(): Promise<unknown> {
      const onBatch = jest.fn().mockResolvedValue(undefined);
      await handler.execute(createSource(), "california", onBatch, "job-1");
      return onBatch.mock.calls[0][1];
    }

    it("allows skipping when the last completed import had this key", async () => {
      ledger.lastCompletedKey.mockResolvedValue(bulkImportKey(createSource()));

      expect(await contextOfFirstBatch()).toEqual({ skipUnchanged: true });
    });

    it("writes every row when the last completed import had another key", async () => {
      ledger.lastCompletedKey.mockResolvedValue("an-older-key");

      expect(await contextOfFirstBatch()).toEqual({ skipUnchanged: false });
    });

    it("forgets another key's entry before the first batch is written", async () => {
      // A run under a new key that died partway would otherwise leave the
      // old entry to license skipping rows it rewrote, after a rollback.
      ledger.lastCompletedKey.mockResolvedValue("an-older-key");
      const onBatch = jest.fn(async () => {
        expect(ledger.forget).toHaveBeenCalled();
        throw new Error("write failed");
      });

      await handler.execute(createSource(), "california", onBatch, "job-1");

      expect(onBatch).toHaveBeenCalled();
      expect(ledger.forget).toHaveBeenCalledWith(
        expect.stringContaining("https://example.com/data.csv"),
      );
      expect(ledger.recordCompleted).not.toHaveBeenCalled();
    });

    it("keeps the entry when the key matches", async () => {
      ledger.lastCompletedKey.mockResolvedValue(bulkImportKey(createSource()));

      await contextOfFirstBatch();

      expect(ledger.forget).not.toHaveBeenCalled();
    });

    it("does not record a resumed import as complete", async () => {
      // Batch 0 came from an earlier attempt, perhaps under another key.
      tracker.startExecution.mockResolvedValue({
        executionId: "exec-1",
        appliedBatches: new Set([0]),
      });
      const csvTwoBatches =
        "CMTE_ID,NAME,AMOUNT\nC001,Jane Doe,500\nC002,John Roe,75";
      (globalThis.fetch as jest.Mock).mockImplementation(async () =>
        mockStreamResponse(csvTwoBatches),
      );
      const onBatch = jest.fn().mockResolvedValue(undefined);

      await handler.execute(
        createSource({
          bulk: { ...createSource().bulk!, batchSize: 1 },
        }),
        "california",
        onBatch,
        "job-1",
      );

      expect(onBatch).toHaveBeenCalledTimes(1);
      expect(ledger.recordCompleted).not.toHaveBeenCalled();
    });

    it("still succeeds when the completed import cannot be recorded", async () => {
      ledger.recordCompleted.mockRejectedValue(new Error("db down"));
      const onBatch = jest.fn().mockResolvedValue(undefined);

      const result = await handler.execute(
        createSource(),
        "california",
        onBatch,
        "job-1",
      );

      expect(result.success).toBe(true);
    });

    it("writes every row when no import of this source has completed", async () => {
      expect(await contextOfFirstBatch()).toEqual({ skipUnchanged: false });
    });

    it("writes every row when the ledger cannot be read", async () => {
      ledger.lastCompletedKey.mockRejectedValue(new Error("db down"));

      expect(await contextOfFirstBatch()).toEqual({ skipUnchanged: false });
    });

    it("writes every row when no ledger is bound", async () => {
      handler = new BulkDownloadHandler(mapper, tracker);

      expect(await contextOfFirstBatch()).toEqual({ skipUnchanged: false });
    });

    it("records a completed import under this source and key", async () => {
      await contextOfFirstBatch();

      expect(ledger.recordCompleted).toHaveBeenCalledWith(
        expect.stringContaining("https://example.com/data.csv"),
        bulkImportKey(createSource()),
        "exec-1",
      );
    });

    it("never records an import that failed partway as complete", async () => {
      const onBatch = jest.fn().mockRejectedValue(new Error("write failed"));

      await handler.execute(createSource(), "california", onBatch, "job-1");

      expect(ledger.recordCompleted).not.toHaveBeenCalled();
    });

    it("links the run to the snapshot its export is archived as (D5)", async () => {
      const archive = { archive: jest.fn().mockResolvedValue("snap-1") };
      handler = new BulkDownloadHandler(mapper, tracker, archive);

      await handler.execute(createSource(), "california", undefined, "job-1");

      expect(tracker.linkSnapshot).toHaveBeenCalledWith("exec-1", "snap-1");
    });

    it("links every run sharing a download to the same snapshot (D4, D5)", async () => {
      const archive = { archive: jest.fn().mockResolvedValue("snap-1") };
      handler = new BulkDownloadHandler(mapper, tracker, archive);
      const scope = createBulkDownloadScope();

      for (const category of ["one", "two"]) {
        await handler.execute(
          createSource({ category }),
          "california",
          undefined,
          "job-1",
          scope,
        );
      }
      await scope.close();

      expect(archive.archive).toHaveBeenCalledTimes(1);
      expect(tracker.linkSnapshot).toHaveBeenCalledTimes(2);
    });
  });

  describe("snapshot archiving (#1277)", () => {
    const csv = "CMTE_ID,NAME,AMOUNT\nC001,Jane Doe,500";
    let archive: { archive: jest.Mock };

    beforeEach(() => {
      archive = { archive: jest.fn().mockResolvedValue(undefined) };
      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse(csv),
      );
    });

    it("offers the downloaded export with its content hash and size", async () => {
      const handlerWithArchive = new BulkDownloadHandler(mapper, null, archive);

      await handlerWithArchive.execute(createSource(), "california");

      expect(archive.archive).toHaveBeenCalledTimes(1);
      const [candidate] = archive.archive.mock.calls[0];
      expect(candidate.contentHash).toBe(
        createHash("sha256").update(Buffer.from(csv)).digest("hex"),
      );
      expect(candidate.byteSize).toBe(Buffer.byteLength(csv));
      expect(candidate.sourceUrl).toBe("https://example.com/data.csv");
      expect(candidate.regionId).toBe("california");
    });

    it("carries the export's own publication date and etag (#991)", async () => {
      // `bulk_snapshots.last_modified` was null on every row since #1277
      // because this header was never read, and #991 shows it to readers as
      // `asOfSource` — so a funding total could never be tied to a snapshot
      // of the public record. CAL-ACCESS does send it.
      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse(csv, true, 200, {
          "last-modified": "Tue, 13 Oct 2026 08:59:20 GMT",
          etag: '"0b1e6b2c6c702da86bd3a5b440948647-153"',
        }),
      );
      const handlerWithArchive = new BulkDownloadHandler(mapper, null, archive);

      await handlerWithArchive.execute(createSource(), "california");

      const [candidate] = archive.archive.mock.calls[0];
      expect(candidate.lastModified).toBe("Tue, 13 Oct 2026 08:59:20 GMT");
      expect(candidate.etag).toBe('"0b1e6b2c6c702da86bd3a5b440948647-153"');
    });

    it("leaves the publication date undefined when the server sends none", async () => {
      // Read defensively: a missing header must not fail an ingest measured
      // in tens of hours, and the read side reports "unknown" rather than
      // inventing a date.
      const handlerWithArchive = new BulkDownloadHandler(mapper, null, archive);

      await handlerWithArchive.execute(createSource(), "california");

      const [candidate] = archive.archive.mock.calls[0];
      expect(candidate.lastModified).toBeUndefined();
    });

    it("hands over a stream that still reads the file", async () => {
      const handlerWithArchive = new BulkDownloadHandler(mapper, null, archive);

      await handlerWithArchive.execute(createSource(), "california");

      // The temp file is deleted as soon as ingest finishes, so the archive
      // has to be able to read it while this call is awaited. A stream that
      // opens too late reads nothing and stores an empty object.
      const [candidate] = archive.archive.mock.calls[0];
      expect(typeof candidate.openStream).toBe("function");
    });

    it("links the snapshot to the run that fetched it", async () => {
      const repo = {
        findExecution: jest.fn().mockResolvedValue(null),
        createExecution: jest.fn().mockResolvedValue({ id: "exec-bulk-1" }),
        updateExecutionStatus: jest.fn().mockResolvedValue(undefined),
        findAppliedBatches: jest.fn().mockResolvedValue([]),
        createBatch: jest.fn().mockResolvedValue(undefined),
        finalizeExecution: jest.fn().mockResolvedValue(undefined),
      };
      const handlerWithArchive = new BulkDownloadHandler(
        mapper,
        new ExecutionTrackerService(repo as never),
        archive,
      );

      await handlerWithArchive.execute(createSource(), "california");

      // This id is what joins the snapshot to the finance rows it produced:
      // row -> execution <- snapshot (#1280).
      const [candidate] = archive.archive.mock.calls[0];
      expect(candidate.executionId).toBe("exec-bulk-1");
    });

    it("ingests normally when archiving fails", async () => {
      archive.archive.mockRejectedValue(new Error("storage unavailable"));
      const handlerWithArchive = new BulkDownloadHandler(mapper, null, archive);

      const result = await handlerWithArchive.execute(
        createSource(),
        "california",
      );

      // Retaining a snapshot is bookkeeping alongside the ingest that is the
      // caller's actual goal. A finance sync measured in tens of hours (#1037)
      // must not be failed by an archive that was unavailable.
      expect(result.items.length).toBeGreaterThan(0);
    });

    it("finalizes the run when the download itself fails", async () => {
      const repo = {
        findExecution: jest.fn().mockResolvedValue(null),
        createExecution: jest.fn().mockResolvedValue({ id: "exec-bulk-1" }),
        updateExecutionStatus: jest.fn().mockResolvedValue(undefined),
        findAppliedBatches: jest.fn().mockResolvedValue([]),
        createBatch: jest.fn().mockResolvedValue(undefined),
        finalizeExecution: jest.fn().mockResolvedValue(undefined),
      };
      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse("", false, 500),
      );
      const tracked = new BulkDownloadHandler(
        mapper,
        new ExecutionTrackerService(repo as never),
        archive,
      );

      await tracked.execute(createSource(), "california");

      // The session now opens before the download, so a failure that happens
      // before streaming starts would otherwise leave the execution row stuck
      // at "running" forever — indistinguishable from a run still in flight.
      expect(repo.finalizeExecution).toHaveBeenCalledWith(
        "exec-bulk-1",
        false,
        expect.anything(),
      );
    });

    it("ingests normally when no archive is bound", async () => {
      const result = await handler.execute(createSource(), "california");

      expect(result.items.length).toBeGreaterThan(0);
    });
  });

  describe("per-record source hashes (#1277)", () => {
    const LINE = "C001,Jane Doe,500";
    const csv = `CMTE_ID,NAME,AMOUNT\n${LINE}\nC002,John Smith,1000`;

    function sha256(value: string): string {
      return createHash("sha256").update(value, "utf8").digest("hex");
    }

    it("hashes the raw export line, not the parsed record", async () => {
      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse(csv),
      );

      const result = await handler.execute(createSource(), "california");

      // The hash must witness what the export said, not our interpretation of
      // it — that is what makes a discrepancy auditable after the fact rather
      // than re-arguable (#991, #992).
      const first = result.items[0] as Record<string, unknown>;
      expect(first.sourceRecordHash).toBe(sha256(LINE));
    });

    it("gives every ingested record a hash", async () => {
      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse(csv),
      );

      const result = await handler.execute(createSource(), "california");

      expect(result.items.length).toBeGreaterThan(0);
      for (const item of result.items) {
        expect((item as Record<string, unknown>).sourceRecordHash).toMatch(
          /^[0-9a-f]{64}$/,
        );
      }
    });

    it("gives different lines different hashes", async () => {
      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse(csv),
      );

      const result = await handler.execute(createSource(), "california");

      const hashes = result.items.map(
        (i) => (i as Record<string, unknown>).sourceRecordHash,
      );
      expect(new Set(hashes).size).toBe(hashes.length);
    });

    it("hashes records reaching persistence through the batch callback", async () => {
      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse(csv),
      );
      const onBatch = jest.fn().mockResolvedValue(undefined);

      await handler.execute(
        createSource({
          bulk: {
            format: "csv",
            columnMappings: { CMTE_ID: "committeeId", NAME: "donorName" },
            batchSize: 10,
          },
        }),
        "california",
        onBatch,
      );

      // Batch-mode records never appear in the returned result — they reach
      // the database only through this callback, so the hash has to be on
      // them here or it is nowhere.
      const batched = onBatch.mock.calls[0][0] as Record<string, unknown>[];
      expect(batched[0].sourceRecordHash).toBe(sha256(LINE));
    });
  });

  describe("execute — successful CSV download", () => {
    it("should download CSV, parse rows, apply column mappings, and map through domain mapper", async () => {
      const csvContent =
        "CMTE_ID,NAME,AMOUNT\nC001,Jane Doe,500\nC002,John Smith,1000";

      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse(csvContent),
      );

      const result = await handler.execute(createSource(), "california");

      expect(result.success).toBe(true);
      expect(result.items).toHaveLength(2);
      expect(mapper.map).toHaveBeenCalledTimes(1);

      const rawItems = mapper.map.mock.calls[0][0].items;
      expect(rawItems[0]).toMatchObject({
        committeeId: "C001",
        donorName: "Jane Doe",
        amount: "500",
      });
      expect(rawItems[1]).toMatchObject({
        committeeId: "C002",
        donorName: "John Smith",
        amount: "1000",
      });
    });
  });

  describe("execute — HTTP error", () => {
    it("should return success: false with error message", async () => {
      (globalThis.fetch as jest.Mock).mockResolvedValue({
        ok: false,
        status: 404,
        statusText: "Not Found",
      });

      const result = await handler.execute(createSource(), "california");

      expect(result.success).toBe(false);
      expect(result.errors).toEqual(
        expect.arrayContaining([expect.stringContaining("404")]),
      );
    });
  });

  describe("execute — no response body", () => {
    it("should return error when response has no body", async () => {
      (globalThis.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        status: 200,
        body: null,
      });

      const result = await handler.execute(createSource(), "california");

      expect(result.success).toBe(false);
      expect(result.errors).toEqual(
        expect.arrayContaining([expect.stringContaining("no body")]),
      );
    });
  });

  describe("parseDelimited — pipe delimiter with column mappings", () => {
    it("should parse pipe-delimited content and apply column mappings", async () => {
      const content = "CMTE_ID|NAME|STATE\nC001|Jane|CA\nC002|John|NY";

      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse(content),
      );

      const source = createSource({
        bulk: {
          format: "csv",
          delimiter: "|",
          columnMappings: {
            CMTE_ID: "committeeId",
            NAME: "donorName",
            STATE: "donorState",
          },
        },
      });

      const result = await handler.execute(source, "california");

      expect(result.items).toHaveLength(2);
      const rawItems = mapper.map.mock.calls[0][0].items;
      expect(rawItems[0]).toMatchObject({
        committeeId: "C001",
        donorName: "Jane",
        donorState: "CA",
      });
    });
  });

  describe("parseDelimited — applies filters", () => {
    it("should skip rows that don't match filter criteria", async () => {
      const content =
        "CMTE_ID,NAME,STATE\nC001,Jane,CA\nC002,John,NY\nC003,Bob,CA";

      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse(content),
      );

      const source = createSource({
        bulk: {
          format: "csv",
          columnMappings: {
            CMTE_ID: "committeeId",
            NAME: "donorName",
          },
          filters: { STATE: "CA" },
        },
      });

      const result = await handler.execute(source, "california");

      const rawItems = mapper.map.mock.calls[0][0].items;
      expect(rawItems).toHaveLength(2);
      expect(rawItems[0]).toMatchObject({ committeeId: "C001" });
      expect(rawItems[1]).toMatchObject({ committeeId: "C003" });
    });
  });

  describe("parseDelimited — skips empty lines", () => {
    it("should skip empty lines in the content", async () => {
      const content = "CMTE_ID,NAME\nC001,Jane\n\n\nC002,John\n";

      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse(content),
      );

      const source = createSource({
        bulk: {
          format: "csv",
          columnMappings: { CMTE_ID: "committeeId", NAME: "donorName" },
        },
      });

      const result = await handler.execute(source, "california");

      const rawItems = mapper.map.mock.calls[0][0].items;
      expect(rawItems).toHaveLength(2);
    });
  });

  describe("getDelimiter", () => {
    it("should use config delimiter when provided", async () => {
      const content = "CMTE_ID|NAME\nC001|Jane";

      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse(content),
      );

      const source = createSource({
        bulk: {
          format: "csv",
          delimiter: "|",
          columnMappings: { CMTE_ID: "committeeId" },
        },
      });

      await handler.execute(source, "california");

      const rawItems = mapper.map.mock.calls[0][0].items;
      expect(rawItems[0]).toMatchObject({ committeeId: "C001" });
    });

    it("should default to tab for TSV format", async () => {
      const content = "CMTE_ID\tNAME\nC001\tJane";

      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse(content),
      );

      const source = createSource({
        bulk: {
          format: "tsv",
          columnMappings: { CMTE_ID: "committeeId" },
        },
      });

      await handler.execute(source, "california");

      const rawItems = mapper.map.mock.calls[0][0].items;
      expect(rawItems[0]).toMatchObject({ committeeId: "C001" });
    });

    it("should default to comma for CSV format", async () => {
      const content = "CMTE_ID,NAME\nC001,Jane";

      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse(content),
      );

      const source = createSource({
        bulk: {
          format: "csv",
          columnMappings: { CMTE_ID: "committeeId" },
        },
      });

      await handler.execute(source, "california");

      const rawItems = mapper.map.mock.calls[0][0].items;
      expect(rawItems[0]).toMatchObject({ committeeId: "C001" });
    });
  });

  describe("inferSourceSystem", () => {
    it("should inject cal_access sourceSystem for cal-access category", async () => {
      const content = "CMTE_ID,NAME\nC001,Jane";

      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse(content),
      );

      const source = createSource({
        category: "cal-access-contributions",
        bulk: {
          format: "csv",
          columnMappings: { CMTE_ID: "committeeId" },
        },
      });

      await handler.execute(source, "california");

      const rawItems = mapper.map.mock.calls[0][0].items;
      expect(rawItems[0].sourceSystem).toBe("cal_access");
    });

    it("should inject fec sourceSystem for FEC category", async () => {
      const content = "CMTE_ID,NAME\nC001,Jane";

      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse(content),
      );

      const source = createSource({
        category: "fec-individual-contributions",
        bulk: {
          format: "csv",
          columnMappings: { CMTE_ID: "committeeId" },
        },
      });

      await handler.execute(source, "california");

      const rawItems = mapper.map.mock.calls[0][0].items;
      expect(rawItems[0].sourceSystem).toBe("fec");
    });
  });

  describe("parseDelimited — warns on missing column headers", () => {
    it("should still parse available columns when some headers are missing", async () => {
      const content = "CMTE_ID,NAME\nC001,Jane";

      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse(content),
      );

      const source = createSource({
        bulk: {
          format: "csv",
          columnMappings: {
            CMTE_ID: "committeeId",
            NONEXISTENT: "missing",
          },
        },
      });

      const result = await handler.execute(source, "california");

      const rawItems = mapper.map.mock.calls[0][0].items;
      expect(rawItems[0]).toMatchObject({ committeeId: "C001" });
      expect(rawItems[0].missing).toBeUndefined();
    });
  });

  describe("execute — network error", () => {
    it("should return error result when fetch throws", async () => {
      (globalThis.fetch as jest.Mock).mockRejectedValue(
        new TypeError("Failed to fetch"),
      );

      const result = await handler.execute(createSource(), "california");

      expect(result.success).toBe(false);
      expect(result.errors).toEqual(
        expect.arrayContaining([expect.stringContaining("Failed to fetch")]),
      );
    });
  });

  describe("execute — headerLines skip", () => {
    it("should skip specified number of header lines", async () => {
      const content = "# Comment line\nCMTE_ID,NAME\nC001,Jane";

      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse(content),
      );

      const source = createSource({
        bulk: {
          format: "csv",
          headerLines: 1,
          columnMappings: { CMTE_ID: "committeeId", NAME: "donorName" },
        },
      });

      await handler.execute(source, "california");

      const rawItems = mapper.map.mock.calls[0][0].items;
      expect(rawItems).toHaveLength(1);
      expect(rawItems[0]).toMatchObject({ committeeId: "C001" });
    });
  });

  describe("execute — ZIP without filePattern", () => {
    it("should return error when no filePattern provided for ZIP format", async () => {
      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse("dummy"),
      );

      const source = createSource({
        bulk: {
          format: "zip_csv",
          columnMappings: { CMTE_ID: "committeeId" },
        } as BulkDownloadConfig,
      });

      const result = await handler.execute(source, "california");

      expect(result.success).toBe(false);
      expect(result.errors).toEqual(
        expect.arrayContaining([expect.stringContaining("filePattern")]),
      );
    });
  });

  describe("pubinfo exports (bills-phase-b.md, D9)", () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const AdmZip = require("adm-zip");

    const HEADERS = ["bill_version_id", "bill_id", "subject", "bill_xml"];
    const MAPPINGS = {
      bill_version_id: "externalId",
      bill_id: "billExternalId",
      subject: "subject",
      bill_xml: "billXml",
    };

    function pubinfoZip(
      lines: string[],
      lobs: Record<string, string>,
    ): Readable {
      const zip = new AdmZip();
      zip.addFile("BILL_VERSION_TBL.dat", Buffer.from(lines.join("\n")));
      for (const [name, content] of Object.entries(lobs)) {
        zip.addFile(name, Buffer.from(content));
      }
      const buffer = zip.toBuffer();
      return new Readable({
        read() {
          this.push(buffer);
          this.push(null);
        },
      });
    }

    function pubinfoSource(extra: Partial<BulkDownloadConfig> = {}) {
      return createSource({
        dataType: DataType.BILLS,
        bulk: {
          format: "zip_tsv",
          filePattern: "BILL_VERSION_TBL.dat",
          headers: HEADERS,
          quoteChar: "`",
          nullToken: "NULL",
          columnMappings: MAPPINGS,
          lobColumns: ["bill_xml"],
          ...extra,
        },
      });
    }

    async function ingest(
      lines: string[],
      lobs: Record<string, string>,
      source = pubinfoSource(),
    ): Promise<Record<string, unknown>[]> {
      (globalThis.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        status: 200,
        body: pubinfoZip(lines, lobs),
      });
      const result = await handler.execute(source, "california");
      expect(result.success).toBe(true);
      return mapper.map.mock.calls.at(-1)![0].items as Record<
        string,
        unknown
      >[];
    }

    const row = (subject: string, lob: string) =>
      ["`V1`", "`B1`", subject, lob].join("\t");

    it("strips backticks and reads NULL as no value", async () => {
      const [item] = await ingest([row("NULL", "BILL_VERSION_TBL_1.lob")], {
        "BILL_VERSION_TBL_1.lob": "<bill/>",
      });
      expect(item).toMatchObject({ externalId: "V1", billExternalId: "B1" });
      expect(item).not.toHaveProperty("subject");
    });

    it("keeps a quoted `NULL`, which is text", async () => {
      const [item] = await ingest([row("`NULL`", "BILL_VERSION_TBL_1.lob")], {
        "BILL_VERSION_TBL_1.lob": "<bill/>",
      });
      expect(item.subject).toBe("NULL");
    });

    it("replaces a lob cell with the entry it names", async () => {
      const [item] = await ingest([row("`An act`", "BILL_VERSION_TBL_7.lob")], {
        "BILL_VERSION_TBL_7.lob": "<bill>text</bill>",
      });
      expect(item.billXml).toBe("<bill>text</bill>");
    });

    it("hashes the same content alike whatever the lob is called", async () => {
      // pubinfo renumbers its .lob files on every export; a hash over the name
      // would rewrite every version every night (K4).
      const [a] = await ingest([row("`An act`", "BILL_VERSION_TBL_1.lob")], {
        "BILL_VERSION_TBL_1.lob": "<bill>text</bill>",
      });
      const [b] = await ingest([row("`An act`", "BILL_VERSION_TBL_9.lob")], {
        "BILL_VERSION_TBL_9.lob": "<bill>text</bill>",
      });
      expect(a.sourceRecordHash).toBe(b.sourceRecordHash);
    });

    it("hashes changed content differently on an unchanged row", async () => {
      const [a] = await ingest([row("`An act`", "BILL_VERSION_TBL_1.lob")], {
        "BILL_VERSION_TBL_1.lob": "<bill>text</bill>",
      });
      const [b] = await ingest([row("`An act`", "BILL_VERSION_TBL_1.lob")], {
        "BILL_VERSION_TBL_1.lob": "<bill>amended</bill>",
      });
      expect(a.sourceRecordHash).not.toBe(b.sourceRecordHash);
    });

    it("fails the source when a lob entry is missing", async () => {
      (globalThis.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        status: 200,
        body: pubinfoZip([row("`An act`", "BILL_VERSION_TBL_1.lob")], {}),
      });
      const result = await handler.execute(pubinfoSource(), "california");
      expect(result.success).toBe(false);
      expect(result.errors.join(" ")).toContain("no entry named");
    });

    it("reads an empty lob entry as empty text, not its name", async () => {
      const [item] = await ingest([row("`An act`", "BILL_VERSION_TBL_1.lob")], {
        "BILL_VERSION_TBL_1.lob": "",
      });
      expect(item.billXml).toBeUndefined();
    });

    describe("a rotating export", () => {
      const rotating = () =>
        pubinfoSource({
          rotatingFile: {
            name: "pubinfo_daily_{weekday}.zip",
            publishedAfter: "21:30",
          },
        });
      const respond = (lastModified: string) =>
        (globalThis.fetch as jest.Mock).mockResolvedValue({
          ok: true,
          status: 200,
          headers: new Headers({ "last-modified": lastModified }),
          body: pubinfoZip([row("`An act`", "BILL_VERSION_TBL_1.lob")], {
            "BILL_VERSION_TBL_1.lob": "<bill/>",
          }),
        });

      it("is resolved from the sync's start, not each source's clock", async () => {
        respond(new Date().toUTCString());
        // Thursday 21:28 Pacific: Thursday's file is not out, so Wednesday's.
        const scope = createBulkDownloadScope(new Date("2026-11-06T05:28:00Z"));
        await handler.execute(
          { ...rotating(), timezone: "America/Los_Angeles" },
          "california",
          undefined,
          undefined,
          scope,
        );
        expect((globalThis.fetch as jest.Mock).mock.calls[0][0]).toBe(
          "https://example.com/pubinfo_daily_Wed.zip",
        );
        await scope.close();
      });

      it("is refused when it is a week old, not today's", async () => {
        respond(new Date(Date.now() - 7 * 86_400_000).toUTCString());
        const result = await handler.execute(rotating(), "california");
        expect(result.success).toBe(false);
        expect(result.errors.join(" ")).toContain("over 48 hours ago");
      });
    });

    it("refuses a lob column the headers do not declare", async () => {
      (globalThis.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        status: 200,
        body: pubinfoZip([row("`An act`", "x.lob")], { "x.lob": "" }),
      });
      const result = await handler.execute(
        pubinfoSource({ lobColumns: ["bill_text"] }),
        "california",
      );
      expect(result.success).toBe(false);
      expect(result.errors.join(" ")).toContain("lobColumns column(s)");
    });
  });

  describe("execute — real ZIP extraction (integration)", () => {
    // These tests use adm-zip to create real ZIP test fixtures,
    // then verify the streaming yauzl extraction path end-to-end.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const AdmZip = require("adm-zip");

    function createZipStream(fileName: string, content: string): Readable {
      const zip = new AdmZip();
      zip.addFile(fileName, Buffer.from(content));
      const zipBuffer = zip.toBuffer();

      return new Readable({
        read() {
          this.push(zipBuffer);
          this.push(null);
        },
      });
    }

    it("should extract and parse a CSV file from a real ZIP", async () => {
      const csvContent = "CMTE_ID,NAME,AMOUNT\nC001,Jane,500\nC002,John,1000";

      (globalThis.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        status: 200,
        body: createZipStream("data.csv", csvContent),
      });

      const source = createSource({
        bulk: {
          format: "zip_csv",
          filePattern: "data.csv",
          columnMappings: {
            CMTE_ID: "committeeId",
            NAME: "donorName",
            AMOUNT: "amount",
          },
        },
      });

      const result = await handler.execute(source, "california");

      expect(result.success).toBe(true);
      expect(result.items).toHaveLength(2);
      const rawItems = mapper.map.mock.calls[0][0].items;
      expect(rawItems[0]).toMatchObject({
        committeeId: "C001",
        donorName: "Jane",
        amount: "500",
      });
    });

    it("should find file by case-insensitive match in ZIP", async () => {
      const csvContent = "CMTE_ID\nC001";

      (globalThis.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        status: 200,
        body: createZipStream("ITCONT.TXT", csvContent),
      });

      const source = createSource({
        bulk: {
          format: "zip_csv",
          filePattern: "itcont.txt",
          columnMappings: { CMTE_ID: "committeeId" },
        },
      });

      const result = await handler.execute(source, "california");

      expect(result.success).toBe(true);
    });

    it("should return error when file not found in ZIP", async () => {
      const csvContent = "CMTE_ID\nC001";

      (globalThis.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        status: 200,
        body: createZipStream("other-file.csv", csvContent),
      });

      const source = createSource({
        bulk: {
          format: "zip_csv",
          filePattern: "itcont.txt",
          columnMappings: { CMTE_ID: "committeeId" },
        },
      });

      const result = await handler.execute(source, "california");

      expect(result.success).toBe(false);
      expect(result.errors).toEqual(
        expect.arrayContaining([expect.stringContaining("not found in ZIP")]),
      );
    });

    it("should parse pipe-delimited TSV from ZIP", async () => {
      const tsvContent = "CMTE_ID|NAME\nC001|Jane";

      (globalThis.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        status: 200,
        body: createZipStream("data.tsv", tsvContent),
      });

      const source = createSource({
        bulk: {
          format: "zip_tsv",
          filePattern: "data.tsv",
          delimiter: "|",
          columnMappings: { CMTE_ID: "committeeId", NAME: "donorName" },
        },
      });

      const result = await handler.execute(source, "california");

      expect(result.success).toBe(true);
      const rawItems = mapper.map.mock.calls[0][0].items;
      expect(rawItems[0]).toMatchObject({
        committeeId: "C001",
        donorName: "Jane",
      });
    });
  });

  describe("batch mode (onBatch callback)", () => {
    it("should flush records via onBatch callback instead of accumulating", async () => {
      const csvContent =
        "CMTE_ID,NAME,AMOUNT\nC001,Alice,100\nC002,Bob,200\nC003,Carol,300";

      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse(csvContent),
      );

      const batches: Record<string, unknown>[][] = [];
      const onBatch = jest.fn(async (items: Record<string, unknown>[]) => {
        batches.push([...items]);
      });

      const source = createSource({
        bulk: {
          format: "csv",
          columnMappings: { CMTE_ID: "committeeId", NAME: "donorName" },
          batchSize: 2,
        },
      });

      const result = await handler.execute(source, "california", onBatch);

      // Items should NOT be accumulated in the result
      expect(result.items).toHaveLength(0);
      expect(result.success).toBe(true);
      expect(result.itemCount).toBe(3);

      // onBatch called with batches of 2, then remainder of 1
      expect(onBatch).toHaveBeenCalledTimes(2);
      expect(batches[0]).toHaveLength(2);
      expect(batches[1]).toHaveLength(1);
    });

    it("should return items normally when no onBatch is provided", async () => {
      const csvContent = "CMTE_ID,NAME,AMOUNT\nC001,Alice,100\nC002,Bob,200";

      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse(csvContent),
      );

      const source = createSource();
      const result = await handler.execute(source, "california");

      expect(result.items).toHaveLength(2);
      expect(result.itemCount).toBeUndefined();
    });
  });

  describe("idempotency (execution tracking)", () => {
    // 5 rows, batchSize=2 → 3 batches: [0,1], [2,3], [4]
    const csvContent =
      "CMTE_ID,NAME\nC001,Alice\nC002,Bob\nC003,Carol\nC004,Dave\nC005,Eve";

    function createTracker(
      appliedBatches: Set<number> = new Set(),
    ): jest.Mocked<ExecutionTrackerService> {
      return {
        isEnabled: true,
        startExecution: jest.fn().mockResolvedValue({
          executionId: "exec-test",
          appliedBatches,
        }),
        recordBatch: jest.fn().mockResolvedValue(true),
        finalizeExecution: jest.fn().mockResolvedValue(undefined),
      } as unknown as jest.Mocked<ExecutionTrackerService>;
    }

    function createBatchSource() {
      return createSource({
        bulk: {
          format: "csv",
          columnMappings: { CMTE_ID: "committeeId", NAME: "donorName" },
          batchSize: 2,
        },
      });
    }

    beforeEach(() => {
      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse(csvContent),
      );
    });

    it("should call onBatch for all batches when none are pre-applied", async () => {
      const tracker = createTracker(new Set());
      handler = new BulkDownloadHandler(mapper, tracker);

      const onBatch = jest.fn().mockResolvedValue(undefined);
      const result = await handler.execute(
        createBatchSource(),
        "california",
        onBatch,
        "job-1",
      );

      expect(onBatch).toHaveBeenCalledTimes(3);
      expect(result.itemCount).toBe(5);
      expect(tracker.startExecution).toHaveBeenCalledWith({
        pipelineJobId: "job-1",
        regionId: "california",
        // Identity carries a per-source discriminator beyond the URL (#984).
        sourceUrl: expect.stringContaining("https://example.com/data.csv"),
        dataType: "campaign_finance",
      });
      expect(tracker.recordBatch).toHaveBeenCalledTimes(3);
      expect(tracker.finalizeExecution).toHaveBeenCalledWith(
        "exec-test",
        true,
        expect.objectContaining({ itemsExtracted: 5 }),
      );
    });

    it("should skip already-applied batches and only call onBatch for new ones (crash-and-retry)", async () => {
      // Simulate: batches 0 and 1 applied in a prior run, batch 2 is new
      const tracker = createTracker(new Set([0, 1]));
      handler = new BulkDownloadHandler(mapper, tracker);

      const onBatch = jest.fn().mockResolvedValue(undefined);
      await handler.execute(
        createBatchSource(),
        "california",
        onBatch,
        "job-1",
      );

      // Only batch 2 (the 5th row) should fire onBatch
      expect(onBatch).toHaveBeenCalledTimes(1);
      // recordBatch called only for the new batch
      expect(tracker.recordBatch).toHaveBeenCalledTimes(1);
      expect(tracker.recordBatch).toHaveBeenCalledWith("exec-test", 2, 1);
    });

    it("should not call onBatch at all when all batches are pre-applied", async () => {
      const tracker = createTracker(new Set([0, 1, 2]));
      handler = new BulkDownloadHandler(mapper, tracker);

      const onBatch = jest.fn().mockResolvedValue(undefined);
      const result = await handler.execute(
        createBatchSource(),
        "california",
        onBatch,
        "job-1",
      );

      expect(onBatch).not.toHaveBeenCalled();
      expect(tracker.recordBatch).not.toHaveBeenCalled();
      expect(result.itemCount).toBe(0);
    });

    it("should finalize as failed and still call finalizeExecution when onBatch throws", async () => {
      const tracker = createTracker(new Set());
      handler = new BulkDownloadHandler(mapper, tracker);

      const onBatch = jest.fn().mockRejectedValue(new Error("DB write failed"));
      // The outer catch returns buildFailureResult, but finalizeExecution fires in the inner finally
      await handler.execute(
        createBatchSource(),
        "california",
        onBatch,
        "job-1",
      );

      expect(tracker.finalizeExecution).toHaveBeenCalledWith(
        "exec-test",
        false,
        expect.objectContaining({ itemsExtracted: 0 }),
      );
    });

    it("tracks a run that has no pipelineJobId (#1280)", async () => {
      const tracker = createTracker();
      handler = new BulkDownloadHandler(mapper, tracker);

      const onBatch = jest.fn().mockResolvedValue(undefined);
      await handler.execute(createBatchSource(), "california", onBatch);

      // This asserted the opposite until #1280. A missing pipelineJobId meant
      // "record nothing", which silently excluded every cron-triggered sync —
      // the reason campaign finance stopped recording executions in August
      // 2026 while continuing to report success. A job-less run is still a
      // real run; it is recorded with a null job id, and only loses resume,
      // which keys on (job, source).
      expect(tracker.startExecution).toHaveBeenCalledWith(
        expect.objectContaining({ pipelineJobId: null }),
      );
      expect(tracker.finalizeExecution).toHaveBeenCalled();
      expect(onBatch).toHaveBeenCalledTimes(3);
    });

    it("should not track when tracker is null", async () => {
      handler = new BulkDownloadHandler(mapper, null);

      const onBatch = jest.fn().mockResolvedValue(undefined);
      const result = await handler.execute(
        createBatchSource(),
        "california",
        onBatch,
        "job-1",
      );

      expect(onBatch).toHaveBeenCalledTimes(3);
      expect(result.itemCount).toBe(5);
    });

    // #950: multiple bulk sources share one archive URL (all CAL-ACCESS
    // tables come from dbwebexport.zip). The execution identity must include
    // the extracted filePattern, else same-URL sources collide on one
    // checkpoint and every source after the first skips its whole stream.
    function createArchiveSource(filePattern: string, category = "Receipts") {
      return createSource({
        url: "https://example.com/dbwebexport.zip",
        category,
        bulk: {
          format: "csv", // filePattern drives the tracked identity regardless of format
          filePattern,
          columnMappings: { CMTE_ID: "committeeId", NAME: "donorName" },
          batchSize: 2,
        },
      });
    }

    it("encodes filePattern into the tracked identity for shared-archive sources (#950)", async () => {
      const tracker = createTracker(new Set());
      handler = new BulkDownloadHandler(mapper, tracker);

      await handler.execute(
        createArchiveSource("RCPT_CD.TSV"),
        "california",
        jest.fn().mockResolvedValue(undefined),
        "job-1",
      );

      expect(tracker.startExecution).toHaveBeenCalledWith({
        pipelineJobId: "job-1",
        regionId: "california",
        sourceUrl: "https://example.com/dbwebexport.zip#RCPT_CD.TSV#Receipts",
        dataType: "campaign_finance",
      });
    });

    it("gives same-URL sources distinct tracked identities so neither skips the other's batches (#950)", async () => {
      const tracker = createTracker(new Set());
      handler = new BulkDownloadHandler(mapper, tracker);

      // Fresh stream per call — a stream is consumed once, and this test
      // runs two executes.
      (globalThis.fetch as jest.Mock).mockImplementation(() =>
        Promise.resolve(mockStreamResponse(csvContent)),
      );

      const onBatch = jest.fn().mockResolvedValue(undefined);
      // Two files from the SAME archive URL — the exact CAL-ACCESS shape.
      await handler.execute(
        createArchiveSource("RCPT_CD.TSV"),
        "california",
        onBatch,
        "job-1",
      );
      await handler.execute(
        createArchiveSource("CVR_CAMPAIGN_DISCLOSURE_CD.TSV"),
        "california",
        onBatch,
        "job-1",
      );

      const trackedUrls = tracker.startExecution.mock.calls.map(
        (c) => (c[0] as { sourceUrl: string }).sourceUrl,
      );
      expect(trackedUrls).toEqual([
        "https://example.com/dbwebexport.zip#RCPT_CD.TSV#Receipts",
        "https://example.com/dbwebexport.zip#CVR_CAMPAIGN_DISCLOSURE_CD.TSV#Receipts",
      ]);
      // Both sources fully ingested (3 batches each) — no cross-source skip.
      expect(onBatch).toHaveBeenCalledTimes(6);
    });

    // #984: #950's filePattern discriminator is not enough. Two sources can
    // read the SAME file from the SAME archive for different purposes —
    // california.json reads CVR_CAMPAIGN_DISCLOSURE_CD.TSV once for Form 496
    // IE cover pages and once for the committee roster. Those collided on one
    // execution row and the second skipped its whole stream, silently.
    it("gives same-file sources distinct identities when only their purpose differs (#984)", async () => {
      const tracker = createTracker(new Set());
      handler = new BulkDownloadHandler(mapper, tracker);
      (globalThis.fetch as jest.Mock).mockImplementation(() =>
        Promise.resolve(mockStreamResponse(csvContent)),
      );

      const onBatch = jest.fn().mockResolvedValue(undefined);
      const file = "CVR_CAMPAIGN_DISCLOSURE_CD.TSV";
      await handler.execute(
        createArchiveSource(file, "CAL-ACCESS IE Cover Pages"),
        "california",
        onBatch,
        "job-1",
      );
      await handler.execute(
        createArchiveSource(file, "CAL-ACCESS Committees"),
        "california",
        onBatch,
        "job-1",
      );

      const trackedUrls = tracker.startExecution.mock.calls.map(
        (c) => (c[0] as { sourceUrl: string }).sourceUrl,
      );
      expect(new Set(trackedUrls).size).toBe(2);
      expect(trackedUrls).toEqual([
        `https://example.com/dbwebexport.zip#${file}#CAL-ACCESS IE Cover Pages`,
        `https://example.com/dbwebexport.zip#${file}#CAL-ACCESS Committees`,
      ]);
      // Neither source skipped the other's batches.
      expect(onBatch).toHaveBeenCalledTimes(6);
    });

    it("falls back to a contentGoal digest when a source has no category (#984)", async () => {
      const tracker = createTracker(new Set());
      handler = new BulkDownloadHandler(mapper, tracker);
      (globalThis.fetch as jest.Mock).mockImplementation(() =>
        Promise.resolve(mockStreamResponse(csvContent)),
      );

      const onBatch = jest.fn().mockResolvedValue(undefined);
      const base = {
        url: "https://example.com/dbwebexport.zip",
        bulk: {
          format: "csv" as const,
          filePattern: "CVR.TSV",
          columnMappings: { CMTE_ID: "committeeId", NAME: "donorName" },
          batchSize: 2,
        },
      };
      // contentGoal is required by DataSourceConfig and necessarily differs
      // between two sources over one file, so it backstops category.
      await handler.execute(
        createSource({ ...base, contentGoal: "Extract IE cover pages" }),
        "california",
        onBatch,
        "job-1",
      );
      await handler.execute(
        createSource({ ...base, contentGoal: "Extract the committee roster" }),
        "california",
        onBatch,
        "job-1",
      );

      const trackedUrls = tracker.startExecution.mock.calls.map(
        (c) => (c[0] as { sourceUrl: string }).sourceUrl,
      );
      expect(new Set(trackedUrls).size).toBe(2);
      expect(onBatch).toHaveBeenCalledTimes(6);
    });

    it("keeps the identity bounded when a category is very long (#984)", async () => {
      const tracker = createTracker(new Set());
      handler = new BulkDownloadHandler(mapper, tracker);

      // source_url is VarChar(1000) — an unbounded category would throw on
      // insert and take the whole sync down.
      await handler.execute(
        createArchiveSource("RCPT_CD.TSV", "X".repeat(5000)),
        "california",
        jest.fn().mockResolvedValue(undefined),
        "job-1",
      );

      const { sourceUrl } = tracker.startExecution.mock
        .calls[0][0] as unknown as { sourceUrl: string };
      expect(sourceUrl.length).toBeLessThan(1000);
      expect(sourceUrl).toContain("RCPT_CD.TSV");
    });
  });

  describe("compositeKey externalId (#980)", () => {
    /** Mirrors CAL-ACCESS RCPT_CD, where TRAN_ID alone repeats across filings. */
    function createCompositeSource(
      compositeKey: string[] | undefined,
      columnMappings: Record<string, string> = {
        TRAN_ID: "externalId",
        AMOUNT: "amount",
      },
    ): DataSourceConfig {
      return createSource({
        bulk: {
          format: "csv",
          columnMappings,
          compositeKey,
        } as BulkDownloadConfig,
      });
    }

    async function rawItemsFor(content: string, source: DataSourceConfig) {
      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse(content),
      );
      await handler.execute(source, "california");
      return mapper.map.mock.calls[0][0].items as Array<
        Record<string, unknown>
      >;
    }

    it("joins the configured columns in order", async () => {
      const items = await rawItemsFor(
        "FILING_ID,AMEND_ID,LINE_ITEM,TRAN_ID,AMOUNT\n2801843,0,7,ABC123,500",
        createCompositeSource([
          "FILING_ID",
          "AMEND_ID",
          "LINE_ITEM",
          "TRAN_ID",
        ]),
      );

      expect(items[0].externalId).toBe("2801843:0:7:ABC123");
    });

    it("keeps rows distinct when TRAN_ID repeats across filings", async () => {
      // The bug this exists to prevent: both rows upsert onto one externalId,
      // so the second silently overwrites the first.
      const items = await rawItemsFor(
        "FILING_ID,AMEND_ID,LINE_ITEM,TRAN_ID,AMOUNT\n" +
          "2801843,0,7,ABC123,500\n" +
          "2801999,0,7,ABC123,750",
        createCompositeSource([
          "FILING_ID",
          "AMEND_ID",
          "LINE_ITEM",
          "TRAN_ID",
        ]),
      );

      expect(items).toHaveLength(2);
      expect(items[0].externalId).not.toBe(items[1].externalId);
    });

    it("preserves empty cells as empty segments so positions never shift", async () => {
      const items = await rawItemsFor(
        "FILING_ID,AMEND_ID,LINE_ITEM,TRAN_ID,AMOUNT\n2801843,,7,ABC123,500",
        createCompositeSource([
          "FILING_ID",
          "AMEND_ID",
          "LINE_ITEM",
          "TRAN_ID",
        ]),
      );

      // Not "2801843:7:ABC123" — that would collide with a row whose AMEND_ID
      // is 7 and LINE_ITEM is ABC123.
      expect(items[0].externalId).toBe("2801843::7:ABC123");
    });

    it("takes precedence over an externalId in columnMappings", async () => {
      const items = await rawItemsFor(
        "FILING_ID,LINE_ITEM,TRAN_ID,AMOUNT\n2801843,7,ABC123,500",
        createCompositeSource(["FILING_ID", "LINE_ITEM"]),
      );

      expect(items[0].externalId).toBe("2801843:7");
    });

    it("leaves externalId to columnMappings when not configured", async () => {
      const items = await rawItemsFor(
        "FILING_ID,LINE_ITEM,TRAN_ID,AMOUNT\n2801843,7,ABC123,500",
        createCompositeSource(undefined),
      );

      expect(items[0].externalId).toBe("ABC123");
    });

    it("throws when a key column is missing from the headers", async () => {
      // Warning-and-continuing would shorten the key for every row and collapse
      // distinct records onto one externalId — silent, total data loss.
      (globalThis.fetch as jest.Mock).mockResolvedValue(
        mockStreamResponse("FILING_ID,AMOUNT\n2801843,500"),
      );

      const result = await handler.execute(
        createCompositeSource(["FILING_ID", "TRAN_ID"]),
        "california",
      );

      expect(result.success).toBe(false);
      expect(result.errors.join(" ")).toContain("TRAN_ID");
    });

    it("drops a row whose key segments are all empty", async () => {
      const items = await rawItemsFor(
        "FILING_ID,TRAN_ID,AMOUNT\n2801843,ABC123,500\n,,750",
        createCompositeSource(["FILING_ID", "TRAN_ID"]),
      );

      expect(items).toHaveLength(1);
      expect(items[0].externalId).toBe("2801843:ABC123");
    });
  });

  describe("format guards", () => {
    it("rejects an xlsx source instead of trying to map its columns", async () => {
      // xlsx belongs to the domain handler that knows what its columns mean.
      // Accepting it here would map a pivot sheet through columnMappings that
      // cannot describe it, and emit quietly wrong rows.
      const source = createSource({
        bulk: { format: "xlsx" } as BulkDownloadConfig,
      });

      await expect(handler.execute(source, "california")).rejects.toThrow(
        /format "xlsx".*generic bulk path does not consume/s,
      );
    });

    it("rejects a pdf table, which a domain handler reads (#1489)", async () => {
      const source = createSource({
        bulk: { format: "pdf" } as BulkDownloadConfig,
      });

      await expect(handler.execute(source, "california")).rejects.toThrow(
        /format "pdf".*generic bulk path does not consume/s,
      );
    });

    it("rejects a json grid, which a domain handler reads (#1486)", async () => {
      const source = createSource({
        bulk: { format: "json" } as BulkDownloadConfig,
      });

      await expect(handler.execute(source, "california")).rejects.toThrow(
        /format "json".*generic bulk path does not consume/s,
      );
    });

    it("names the source when a delimited format has no columnMappings", async () => {
      // columnMappings became optional so xlsx sources could omit it. A csv
      // without it would otherwise parse every row into nothing.
      const source = createSource({
        url: "https://example.com/unmapped.csv",
        bulk: { format: "csv" } as BulkDownloadConfig,
      });

      await expect(handler.execute(source, "california")).rejects.toThrow(
        /unmapped\.csv.*no columnMappings/s,
      );
    });
  });
});
