import "reflect-metadata";
import {
  DeclarativeRegionPlugin,
  type IPipelineService,
} from "../src/declarative/declarative-region-plugin";
import { collectSourceFailures } from "../src/declarative/source-failures";
import type {
  DeclarativeRegionConfig,
  ExtractionResult,
} from "@opuspopuli/common";
import { DataType } from "@opuspopuli/common";

// Mock NestJS Logger
jest.mock("@nestjs/common", () => ({
  Injectable: () => (target: any) => target,
  Optional: () => () => {},
  Inject: () => () => {},
  Logger: jest.fn().mockImplementation(() => ({
    log: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
  })),
}));

const createMockConfig = (
  overrides?: Partial<DeclarativeRegionConfig>,
): DeclarativeRegionConfig => ({
  regionId: "california",
  regionName: "California",
  description: "California civic data",
  timezone: "America/Los_Angeles",
  dataSources: [
    {
      url: "https://example.com/propositions",
      dataType: DataType.PROPOSITIONS,
      contentGoal: "Extract ballot measures",
    },
    {
      url: "https://example.com/assembly-meetings",
      dataType: DataType.MEETINGS,
      contentGoal: "Extract Assembly meetings",
      category: "Assembly",
    },
    {
      url: "https://example.com/senate-meetings",
      dataType: DataType.MEETINGS,
      contentGoal: "Extract Senate meetings",
      category: "Senate",
    },
    {
      url: "https://example.com/representatives",
      dataType: DataType.REPRESENTATIVES,
      contentGoal: "Extract representatives",
    },
  ],
  ...overrides,
});

const createCampaignFinanceConfig = (): DeclarativeRegionConfig =>
  createMockConfig({
    dataSources: [
      {
        url: "https://api.fec.gov/contributions",
        dataType: DataType.CAMPAIGN_FINANCE,
        contentGoal: "Extract contributions",
        category: "fec-contributions",
        sourceType: "api",
      },
      {
        url: "https://api.fec.gov/expenditures",
        dataType: DataType.CAMPAIGN_FINANCE,
        contentGoal: "Extract expenditures",
        category: "fec-expenditures",
        sourceType: "api",
      },
      {
        url: "https://example.com/propositions",
        dataType: DataType.PROPOSITIONS,
        contentGoal: "Extract ballot measures",
      },
    ],
  });

const createMockPipeline = (): jest.Mocked<IPipelineService> => ({
  execute: jest.fn(),
  invalidateManifest: jest.fn().mockResolvedValue(0),
});

const createExtractionResult = <T>(items: T[]): ExtractionResult<T> => ({
  items,
  manifestVersion: 1,
  success: true,
  warnings: [],
  errors: [],
  extractionTimeMs: 100,
});

describe("DeclarativeRegionPlugin", () => {
  let config: DeclarativeRegionConfig;
  let pipeline: jest.Mocked<IPipelineService>;
  let plugin: DeclarativeRegionPlugin;

  beforeEach(() => {
    config = createMockConfig();
    pipeline = createMockPipeline();
    plugin = new DeclarativeRegionPlugin(config, pipeline);
  });

  describe("metadata methods", () => {
    it("should return the region ID as the name", () => {
      expect(plugin.getName()).toBe("california");
    });

    it("should return declarative version string", () => {
      expect(plugin.getVersion()).toBe("1.0.0-declarative");
    });

    it("should return region info from config", () => {
      const info = plugin.getRegionInfo();

      expect(info).toEqual({
        id: "california",
        name: "California",
        description: "California civic data",
        timezone: "America/Los_Angeles",
        dataSourceUrls: [
          "https://example.com/propositions",
          "https://example.com/assembly-meetings",
          "https://example.com/senate-meetings",
          "https://example.com/representatives",
        ],
      });
    });

    it("should return unique supported data types", () => {
      const types = plugin.getSupportedDataTypes();

      expect(types).toHaveLength(3);
      expect(types).toContain(DataType.PROPOSITIONS);
      expect(types).toContain(DataType.MEETINGS);
      expect(types).toContain(DataType.REPRESENTATIVES);
    });
  });

  // #1600: a source we can't read stays in the config, so the page can say
  // what is missing, where we tried and why. A sync must never fetch it.
  describe("sources declared unavailable (#1600)", () => {
    const unavailable = {
      reason: "browser-check" as const,
      checkedOn: "2026-12-17",
    };

    beforeEach(() => {
      config = createMockConfig({
        dataSources: [
          {
            url: "https://example.com/measures",
            dataType: DataType.PROPOSITIONS,
            contentGoal: "Extract ballot measures",
            unavailable,
          },
          {
            url: "https://example.com/meetings",
            dataType: DataType.MEETINGS,
            contentGoal: "Extract meetings",
          },
          {
            url: "https://example.com/board",
            dataType: DataType.REPRESENTATIVES,
            contentGoal: "Extract the board",
            unavailable,
          },
        ],
      });
      plugin = new DeclarativeRegionPlugin(config, pipeline);
    });

    it("leaves an only-unavailable type out of the supported types", () => {
      expect(plugin.getSupportedDataTypes()).toEqual([DataType.MEETINGS]);
    });

    it("names each type it can read no source of, with the reason", () => {
      expect(plugin.getUnavailableDataTypes()).toEqual([
        { dataType: DataType.PROPOSITIONS, reason: "browser-check" },
        { dataType: DataType.REPRESENTATIVES, reason: "browser-check" },
      ]);
    });

    it("counts readable and declared sources apart in its health", async () => {
      await plugin.initialize();

      const health = await plugin.healthCheck();

      expect(health.message).toContain(
        "1 data sources readable, 2 declared unavailable",
      );
      expect(health.metadata).toMatchObject({
        dataSourceCount: 1,
        unavailableSourceCount: 2,
      });
    });

    it("leaves unavailable sources out of getDataSources", () => {
      expect(plugin.getDataSources().map((s) => s.url)).toEqual([
        "https://example.com/meetings",
      ]);
      expect(plugin.getDataSources(DataType.PROPOSITIONS)).toEqual([]);
    });

    it("fetches nothing for a type whose only source is unavailable", async () => {
      await expect(plugin.fetchPropositions()).resolves.toEqual([]);
      await expect(plugin.fetchRepresentatives()).resolves.toEqual([]);
      expect(pipeline.execute).not.toHaveBeenCalled();
    });

    it("still fetches the readable sources", async () => {
      pipeline.execute.mockResolvedValue(createExtractionResult([]));

      await plugin.fetchMeetings();

      expect(pipeline.execute).toHaveBeenCalledTimes(1);
      expect(pipeline.execute.mock.calls[0][0]).toMatchObject({
        url: "https://example.com/meetings",
      });
    });
  });

  describe("fetchPropositions", () => {
    it("should call pipeline.execute for proposition sources", async () => {
      const mockProps = [
        { externalId: "P-1", title: "Prop 1", summary: "S", status: "pending" },
      ];
      pipeline.execute.mockResolvedValue(createExtractionResult(mockProps));

      const result = await plugin.fetchPropositions();

      expect(pipeline.execute).toHaveBeenCalledTimes(1);
      expect(pipeline.execute).toHaveBeenCalledWith(
        { ...config.dataSources[0], timezone: "America/Los_Angeles" },
        "california",
        undefined,
        undefined,
        { bulkDownloads: expect.any(Object) },
      );
      expect(result).toEqual(mockProps);
    });

    it("stamps the region's timezone on a source that names none", async () => {
      // A meeting printed as "10/29/26 5pm" is Pacific wall-clock; the
      // mapper reads it in this zone (meetings-phase-b.md).
      pipeline.execute.mockResolvedValue(createExtractionResult([]));

      await plugin.fetchPropositions();

      expect(pipeline.execute.mock.calls[0][0].timezone).toBe(
        "America/Los_Angeles",
      );
    });

    it("keeps a source's own timezone over the region's", async () => {
      const ownZone = createMockConfig({
        dataSources: [
          { ...config.dataSources[0], timezone: "America/New_York" },
        ],
      });
      const p = new DeclarativeRegionPlugin(ownZone, pipeline);
      pipeline.execute.mockResolvedValue(createExtractionResult([]));

      await p.fetchPropositions();

      expect(pipeline.execute.mock.calls[0][0].timezone).toBe(
        "America/New_York",
      );
    });

    it("should return empty array when no proposition sources configured", async () => {
      const noPropsConfig = createMockConfig({
        dataSources: [
          {
            url: "https://example.com/meetings",
            dataType: DataType.MEETINGS,
            contentGoal: "meetings",
          },
        ],
      });
      plugin = new DeclarativeRegionPlugin(noPropsConfig, pipeline);

      const result = await plugin.fetchPropositions();

      expect(result).toEqual([]);
      expect(pipeline.execute).not.toHaveBeenCalled();
    });
  });

  describe("fetchElectionDates (#1496)", () => {
    const calendar = {
      url: "https://elections.example.gov/upcoming",
      dataType: DataType.ELECTION_DATES,
      contentGoal: "Upcoming elections and their key dates",
      sourceType: "html_scrape" as const,
    };

    it("reads the calendar through the pipeline, with the run's job id", async () => {
      const elections = [
        {
          name: "General Election",
          kind: "general",
          date: "2028-11-07",
          registrationDeadline: "2028-10-23",
        },
      ];
      pipeline.execute.mockResolvedValue(createExtractionResult(elections));
      plugin = new DeclarativeRegionPlugin(
        createMockConfig({ dataSources: [calendar] }),
        pipeline,
      );

      const result = await plugin.fetchElectionDates("job-1");

      expect(pipeline.execute).toHaveBeenCalledWith(
        { ...calendar, timezone: "America/Los_Angeles" },
        "california",
        undefined,
        "job-1",
        { bulkDownloads: expect.any(Object) },
      );
      expect(result).toEqual(elections);
    });

    it("is empty with no calendar configured", async () => {
      expect(await plugin.fetchElectionDates()).toEqual([]);
      expect(pipeline.execute).not.toHaveBeenCalled();
    });
  });

  describe("fetchMeetings", () => {
    it("should call pipeline.execute for all meeting sources and concatenate results", async () => {
      const assemblyMeetings = [
        { externalId: "M-1", title: "Assembly Meeting" },
      ];
      const senateMeetings = [{ externalId: "M-2", title: "Senate Meeting" }];

      pipeline.execute
        .mockResolvedValueOnce(createExtractionResult(assemblyMeetings))
        .mockResolvedValueOnce(createExtractionResult(senateMeetings));

      const result = await plugin.fetchMeetings();

      expect(pipeline.execute).toHaveBeenCalledTimes(2);
      expect(result).toHaveLength(2);
      expect(result[0]).toEqual(assemblyMeetings[0]);
      expect(result[1]).toEqual(senateMeetings[0]);
    });

    it("isolates per-source failures in fetchByDataType so one bad source doesn't abort the others (#801)", async () => {
      // fetchMeetings (and fetchBills / fetchPropositions / fetchCampaignFinance)
      // go through the shared fetchByDataType helper. Same per-source isolation
      // guarantee as fetchRepresentatives: a thrown error on one source must
      // not discard successes from preceding sources.
      const assemblyMeetings = [
        { externalId: "M-1", title: "Assembly Meeting" },
      ];
      pipeline.execute
        .mockResolvedValueOnce(createExtractionResult(assemblyMeetings))
        .mockRejectedValueOnce(new Error("Senate scrape blew up"));

      const result = await plugin.fetchMeetings();

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual(assemblyMeetings[0]);
    });

    it("returns whatever did succeed when ALL fetchByDataType sources fail (#801)", async () => {
      pipeline.execute
        .mockRejectedValueOnce(new Error("first source failed"))
        .mockRejectedValueOnce(new Error("second source failed"));

      await expect(plugin.fetchMeetings()).resolves.toEqual([]);
    });
  });

  describe("fetchRepresentatives", () => {
    it("should call pipeline.execute for representative sources", async () => {
      const reps = [
        {
          externalId: "R-1",
          name: "Jane Doe",
          chamber: "Assembly",
          district: "42",
        },
      ];
      pipeline.execute.mockResolvedValue(createExtractionResult(reps));

      const result = await plugin.fetchRepresentatives();

      expect(pipeline.execute).toHaveBeenCalledTimes(1);
      expect(result).toEqual(reps);
    });

    it("stamps chamber from each source's category when the scraped rep is missing one (multi-source state-level case)", async () => {
      // Real-world shape: a state region has two REPRESENTATIVES sources
      // (Assembly / Senate). The scraped HTML doesn't include the chamber
      // explicitly — it lives on the data source's `category`. The plugin
      // must attribute per-source so each rep gets the correct chamber.
      const multiChamberConfig = createMockConfig({
        dataSources: [
          {
            url: "https://www.assembly.example.gov/members",
            dataType: DataType.REPRESENTATIVES,
            contentGoal: "Extract assembly members",
            category: "Assembly",
          },
          {
            url: "https://www.senate.example.gov/members",
            dataType: DataType.REPRESENTATIVES,
            contentGoal: "Extract senators",
            category: "Senate",
          },
        ],
      });
      plugin = new DeclarativeRegionPlugin(multiChamberConfig, pipeline);

      const assemblyReps = [
        { externalId: "A-1", name: "Anna Assembly", district: "1" },
      ];
      const senateReps = [
        { externalId: "S-1", name: "Sam Senate", district: "30" },
      ];
      pipeline.execute
        .mockResolvedValueOnce(createExtractionResult(assemblyReps))
        .mockResolvedValueOnce(createExtractionResult(senateReps));

      const result = await plugin.fetchRepresentatives();

      expect(pipeline.execute).toHaveBeenCalledTimes(2);
      expect(result).toHaveLength(2);
      expect(result[0]).toMatchObject({
        externalId: "A-1",
        chamber: "Assembly",
      });
      expect(result[1]).toMatchObject({ externalId: "S-1", chamber: "Senate" });
    });

    it("preserves an existing chamber on the scraped rep when the source has a category", async () => {
      // If the scraper somehow already extracted a chamber, the per-source
      // stamp must not overwrite it — pre-existing chamber wins.
      const config = createMockConfig({
        dataSources: [
          {
            url: "https://www.assembly.example.gov/members",
            dataType: DataType.REPRESENTATIVES,
            contentGoal: "Extract assembly members",
            category: "Assembly",
          },
        ],
      });
      plugin = new DeclarativeRegionPlugin(config, pipeline);

      pipeline.execute.mockResolvedValue(
        createExtractionResult([
          {
            externalId: "R-9",
            name: "Override Person",
            chamber: "Senate", // already set by scraper
            district: "9",
          },
        ]),
      );

      const result = await plugin.fetchRepresentatives();

      expect(result[0]).toMatchObject({ externalId: "R-9", chamber: "Senate" });
    });

    it("returns reps without chamber when the source has no category", async () => {
      // No category on the source → nothing to stamp, leave chamber as-is.
      const config = createMockConfig({
        dataSources: [
          {
            url: "https://www.example.gov/members",
            dataType: DataType.REPRESENTATIVES,
            contentGoal: "Extract members",
            // no category
          },
        ],
      });
      plugin = new DeclarativeRegionPlugin(config, pipeline);

      pipeline.execute.mockResolvedValue(
        createExtractionResult([
          { externalId: "R-x", name: "No Chamber", district: "1" },
        ]),
      );

      const result = await plugin.fetchRepresentatives();

      expect(result[0]).not.toHaveProperty("chamber");
    });

    it("returns an empty array when no representative sources are configured", async () => {
      const config = createMockConfig({
        dataSources: [
          {
            url: "https://example.com/something-else",
            dataType: DataType.MEETINGS,
            contentGoal: "meetings",
          },
        ],
      });
      plugin = new DeclarativeRegionPlugin(config, pipeline);

      const result = await plugin.fetchRepresentatives();

      expect(result).toEqual([]);
      expect(pipeline.execute).not.toHaveBeenCalled();
    });

    it("isolates per-source failures so one bad source doesn't abort the others (#801)", async () => {
      // Before #801, throwing inside the for-loop discarded `allReps` and
      // the caller saw no items at all — even if other sources succeeded.
      // California regressed this way: Assembly threw and Senate was lost.
      // Now: errors are caught per-source, successful items still returned.
      const multiChamberConfig = createMockConfig({
        dataSources: [
          {
            url: "https://www.assembly.example.gov/members",
            dataType: DataType.REPRESENTATIVES,
            contentGoal: "Extract assembly members",
            category: "Assembly",
          },
          {
            url: "https://www.senate.example.gov/members",
            dataType: DataType.REPRESENTATIVES,
            contentGoal: "Extract senators",
            category: "Senate",
          },
        ],
      });
      plugin = new DeclarativeRegionPlugin(multiChamberConfig, pipeline);

      const senateReps = [
        { externalId: "S-1", name: "Sam Senate", district: "30" },
      ];
      pipeline.execute
        .mockRejectedValueOnce(new Error("Assembly scrape blew up"))
        .mockResolvedValueOnce(createExtractionResult(senateReps));

      const result = await plugin.fetchRepresentatives();

      // Senate still landed, Assembly's failure didn't abort the whole batch.
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({ externalId: "S-1", chamber: "Senate" });
    });

    it("counts a source that failed as failed — not as fetched", async () => {
      // 2026-10-27: the Senate roster failed every attempt and the sync
      // logged "Fetched 80 representatives items from 2/2 source(s)".
      const config = createMockConfig({
        dataSources: [
          {
            url: "https://a.example.gov/members",
            dataType: DataType.REPRESENTATIVES,
            contentGoal: "x",
            category: "Assembly",
          },
          {
            url: "https://b.example.gov/members",
            dataType: DataType.REPRESENTATIVES,
            contentGoal: "y",
            category: "Senate",
          },
        ],
      });
      plugin = new DeclarativeRegionPlugin(config, pipeline);
      const log = jest.spyOn(
        (plugin as unknown as { logger: { log: () => void } }).logger,
        "log",
      );
      pipeline.execute
        .mockResolvedValueOnce(
          createExtractionResult([
            { externalId: "A-1", name: "A", district: "1" },
          ]),
        )
        .mockRejectedValueOnce(
          new Error("Circuit breaker open for Extraction"),
        );

      await plugin.fetchRepresentatives();

      expect(log).toHaveBeenCalledWith(
        expect.stringContaining("from 1/2 source(s) (1 source(s) failed"),
      );
    });

    it("returns an empty array (rather than throwing) when ALL sources fail (#801)", async () => {
      // Edge of per-source isolation: if every source errors, the caller
      // still gets a resolved promise with [] — not a rejection.
      // Persistence layer then writes nothing rather than crashing the
      // syncRegionData mutation.
      const config = createMockConfig({
        dataSources: [
          {
            url: "https://a.example.gov/members",
            dataType: DataType.REPRESENTATIVES,
            contentGoal: "x",
            category: "Assembly",
          },
          {
            url: "https://b.example.gov/members",
            dataType: DataType.REPRESENTATIVES,
            contentGoal: "y",
            category: "Senate",
          },
        ],
      });
      plugin = new DeclarativeRegionPlugin(config, pipeline);

      pipeline.execute
        .mockRejectedValueOnce(new Error("a failed"))
        .mockRejectedValueOnce(new Error("b failed"));

      await expect(plugin.fetchRepresentatives()).resolves.toEqual([]);
    });
  });

  describe("error handling", () => {
    it("should continue fetching remaining sources when one fails", async () => {
      const senateMeetings = [{ externalId: "M-2", title: "Senate Meeting" }];

      pipeline.execute
        .mockRejectedValueOnce(new Error("Network timeout"))
        .mockResolvedValueOnce(createExtractionResult(senateMeetings));

      const result = await plugin.fetchMeetings();

      expect(pipeline.execute).toHaveBeenCalledTimes(2);
      expect(result).toHaveLength(1);
      expect(result[0]).toEqual(senateMeetings[0]);
    });

    it("should return empty array when all sources fail", async () => {
      pipeline.execute.mockRejectedValue(new Error("Network error"));

      const result = await plugin.fetchPropositions();

      expect(result).toEqual([]);
    });
  });

  describe("healthCheck", () => {
    it("should report unhealthy before initialization", async () => {
      const health = await plugin.healthCheck();

      expect(health.healthy).toBe(false);
      expect(health.message).toContain("not initialized");
    });

    it("should report healthy after initialization", async () => {
      await plugin.initialize();

      const health = await plugin.healthCheck();

      expect(health.healthy).toBe(true);
      expect(health.message).toContain("operational");
      expect(health.metadata).toEqual({
        regionId: "california",
        dataSourceCount: 4,
        unavailableSourceCount: 0,
        supportedTypes: expect.arrayContaining([
          DataType.PROPOSITIONS,
          DataType.MEETINGS,
          DataType.REPRESENTATIVES,
        ]),
      });
    });
  });

  describe("fetchCampaignFinance", () => {
    let cfPlugin: DeclarativeRegionPlugin;
    let cfPipeline: jest.Mocked<IPipelineService>;

    beforeEach(() => {
      cfPipeline = createMockPipeline();
      cfPlugin = new DeclarativeRegionPlugin(
        createCampaignFinanceConfig(),
        cfPipeline,
      );
    });

    it("should separate mixed items into committees, contributions, expenditures, and independentExpenditures", async () => {
      const mixedItems = [
        { donorName: "Jane Smith", amount: 500, committeeId: "C001" },
        { payeeName: "Ad Agency", amount: 1000, committeeId: "C001" },
        {
          supportOrOppose: "S",
          committeeName: "PAC-1",
          amount: 5000,
          committeeId: "C002",
        },
        {
          sourceSystem: "fec",
          type: "pac",
          externalId: "COM-1",
          name: "Citizens PAC",
        },
      ];

      cfPipeline.execute
        .mockResolvedValueOnce(createExtractionResult(mixedItems.slice(0, 2)))
        .mockResolvedValueOnce(createExtractionResult(mixedItems.slice(2)));

      const result = await cfPlugin.fetchCampaignFinance();

      expect(result.contributions).toHaveLength(1);
      expect(result.contributions[0]).toMatchObject({
        donorName: "Jane Smith",
        amount: 500,
      });
      expect(result.expenditures).toHaveLength(1);
      expect(result.expenditures[0]).toMatchObject({
        payeeName: "Ad Agency",
      });
      expect(result.independentExpenditures).toHaveLength(1);
      expect(result.independentExpenditures[0]).toMatchObject({
        supportOrOppose: "S",
        committeeName: "PAC-1",
      });
      expect(result.committees).toHaveLength(1);
      expect(result.committees[0]).toMatchObject({
        sourceSystem: "fec",
        type: "pac",
      });
    });

    it("separates SMRY_CD summary lines out of the contribution bucket (#992)", async () => {
      // Contributions is the fall-through bucket here, so a summary row landing
      // there would inflate the very total it exists to reconcile against.
      // Two campaign_finance sources are configured; only the first carries
      // summary rows.
      cfPipeline.execute
        .mockResolvedValueOnce(
          createExtractionResult([
            {
              externalId: "2505994:1:F460:1",
              filingId: "2505994",
              amendId: 1,
              formType: "F460",
              lineItem: "1",
              amountA: 170988.25,
              sourceSystem: "cal_access",
            },
          ]),
        )
        .mockResolvedValueOnce(createExtractionResult([]));

      const result = await cfPlugin.fetchCampaignFinance();

      expect(result.filingSummaries).toHaveLength(1);
      expect(result.filingSummaries[0]).toMatchObject({
        filingId: "2505994",
        lineItem: "1",
      });
      expect(result.contributions).toEqual([]);
    });

    it("gives every source one download scope and closes it afterwards (D4)", async () => {
      cfPipeline.execute
        .mockRejectedValueOnce(new Error("HTTP 503"))
        .mockResolvedValue(createExtractionResult([]));

      await cfPlugin.fetchCampaignFinance();

      const scopes = cfPipeline.execute.mock.calls.map(
        (call) => call[4]?.bulkDownloads,
      );
      expect(scopes.length).toBeGreaterThan(1);
      expect(new Set(scopes).size).toBe(1);
      // Closed even though a source failed: a closed scope refuses work.
      await expect(
        scopes[0]!.acquire("url", async () => ({ release: async () => {} })),
      ).rejects.toThrow("Download scope closed");
    });

    it("should return empty arrays when pipeline returns no items", async () => {
      cfPipeline.execute.mockResolvedValue(createExtractionResult([]));

      const result = await cfPlugin.fetchCampaignFinance();

      expect(result.committees).toEqual([]);
      expect(result.contributions).toEqual([]);
      expect(result.expenditures).toEqual([]);
      expect(result.independentExpenditures).toEqual([]);
    });

    it("should return empty result when no campaign finance sources configured", async () => {
      // Use the original config which has no campaign_finance sources
      const result = await plugin.fetchCampaignFinance();

      expect(result.committees).toEqual([]);
      expect(result.contributions).toEqual([]);
      expect(result.expenditures).toEqual([]);
      expect(result.independentExpenditures).toEqual([]);
      expect(pipeline.execute).not.toHaveBeenCalled();
    });
  });

  describe("fetchByDataType — multi-source", () => {
    it("should concatenate results from multiple sources of the same dataType", async () => {
      const meeting1 = [{ externalId: "M-1", title: "Assembly Meeting" }];
      const meeting2 = [{ externalId: "M-2", title: "Senate Meeting" }];

      pipeline.execute
        .mockResolvedValueOnce(createExtractionResult(meeting1))
        .mockResolvedValueOnce(createExtractionResult(meeting2));

      const result = await plugin.fetchMeetings();

      expect(result).toHaveLength(2);
      expect(pipeline.execute).toHaveBeenCalledTimes(2);
    });

    it("should continue on error from one source and still return items from others", async () => {
      pipeline.execute
        .mockRejectedValueOnce(new Error("Timeout"))
        .mockResolvedValueOnce(
          createExtractionResult([{ externalId: "M-2", title: "Senate" }]),
        );

      const result = await plugin.fetchMeetings();

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({ externalId: "M-2" });
    });

    it("should log warnings from pipeline results", async () => {
      pipeline.execute.mockResolvedValue({
        items: [{ externalId: "P-1", title: "Test" }],
        manifestVersion: 1,
        success: true,
        warnings: ["Partial data"],
        errors: [],
        extractionTimeMs: 100,
      });

      const result = await plugin.fetchPropositions();

      expect(result).toHaveLength(1);
    });

    it("should log errors from pipeline results", async () => {
      pipeline.execute.mockResolvedValue({
        items: [{ externalId: "P-1", title: "Test" }],
        manifestVersion: 1,
        success: true,
        warnings: [],
        errors: ["Non-fatal error"],
        extractionTimeMs: 100,
      });

      const result = await plugin.fetchPropositions();

      expect(result).toHaveLength(1);
    });
  });

  describe("sources that cannot be read (#1595)", () => {
    const unreadable = (
      overrides: Partial<ExtractionResult<unknown>> = {},
    ): ExtractionResult<unknown> => ({
      ...createExtractionResult([]),
      success: false,
      errors: ["API error HTTP 403: Forbidden"],
      ...overrides,
    });

    it("reports a source the pipeline returned as failed", async () => {
      pipeline.execute.mockResolvedValue(unreadable());

      const { value, failures } = await collectSourceFailures(() =>
        plugin.fetchPropositions(),
      );

      expect(value).toEqual([]);
      expect(failures).toEqual([
        {
          dataType: "propositions",
          url: "https://example.com/propositions",
          message: "API error HTTP 403: Forbidden",
        },
      ]);
    });

    it("reports a source that threw, and keeps the others' items", async () => {
      pipeline.execute
        .mockResolvedValueOnce(
          createExtractionResult([{ externalId: "M-1", title: "Assembly" }]),
        )
        .mockRejectedValueOnce(new Error("HTTP 403: Forbidden"));

      const { value, failures } = await collectSourceFailures(() =>
        plugin.fetchMeetings(),
      );

      expect(value).toHaveLength(1);
      expect(failures).toEqual([
        expect.objectContaining({
          url: "https://example.com/senate-meetings",
          message: "HTTP 403: Forbidden",
        }),
      ]);
    });

    // #1642: the roster was read, but no declared detail selector found
    // anything — the site changed. The job says so; the rows still go.
    it("reports a roster whose detail pages all changed, and keeps its rows", async () => {
      pipeline.execute.mockResolvedValue({
        ...createExtractionResult([{ externalId: "R-1", name: "A Member" }]),
        selectorFailures: [
          {
            kind: "detail_plan_miss",
            missRatio: 1,
            message: "Every declared detail field (bio) was empty",
          },
        ],
      });

      const { value, failures } = await collectSourceFailures(() =>
        plugin.fetchRepresentatives(),
      );

      expect(value).toEqual([{ externalId: "R-1", name: "A Member" }]);
      expect(failures).toEqual([
        expect.objectContaining({
          dataType: "representatives",
          message: "Every declared detail field (bio) was empty",
        }),
      ]);
    });

    it("does not fail a roster for one sparse detail field", async () => {
      pipeline.execute.mockResolvedValue({
        ...createExtractionResult([{ externalId: "R-1", name: "A Member" }]),
        selectorFailures: [
          {
            kind: "detail_field_miss",
            field: "contactInfo.email",
            missRatio: 1,
            message: "email empty",
          },
        ],
      });

      const { failures } = await collectSourceFailures(() =>
        plugin.fetchRepresentatives(),
      );

      expect(failures).toEqual([]);
    });

    it("reports an unreadable roster", async () => {
      pipeline.execute.mockResolvedValue(unreadable());

      const { failures } = await collectSourceFailures(() =>
        plugin.fetchRepresentatives(),
      );

      expect(failures).toEqual([
        expect.objectContaining({ dataType: "representatives" }),
      ]);
    });

    it.each([
      ["a page with nothing on it", createExtractionResult([])],
      [
        "a page where some items failed validation",
        {
          ...createExtractionResult([{ externalId: "P-1", title: "Test" }]),
          errors: ["item 2: missing title"],
        },
      ],
      ["a stream that delivered items", unreadable({ itemCount: 12 })],
    ])("does not report %s", async (_label, result) => {
      pipeline.execute.mockResolvedValue(result as ExtractionResult<unknown>);

      const { failures } = await collectSourceFailures(() =>
        plugin.fetchPropositions(),
      );

      expect(failures).toEqual([]);
    });

    it("resolves outside a collection, as before", async () => {
      pipeline.execute.mockResolvedValue(unreadable());

      await expect(plugin.fetchPropositions()).resolves.toEqual([]);
    });
  });

  describe("getSupportedDataTypes", () => {
    it("should include campaign_finance when configured", () => {
      const cfPlugin = new DeclarativeRegionPlugin(
        createCampaignFinanceConfig(),
        createMockPipeline(),
      );

      const types = cfPlugin.getSupportedDataTypes();

      expect(types).toContain(DataType.CAMPAIGN_FINANCE);
      expect(types).toContain(DataType.PROPOSITIONS);
    });

    it("should deduplicate data types from multiple sources", () => {
      const cfPlugin = new DeclarativeRegionPlugin(
        createCampaignFinanceConfig(),
        createMockPipeline(),
      );

      const types = cfPlugin.getSupportedDataTypes();

      // campaign_finance appears in 2 sources, but should be deduplicated
      const campaignFinanceCount = types.filter(
        (t) => t === DataType.CAMPAIGN_FINANCE,
      ).length;
      expect(campaignFinanceCount).toBe(1);
    });
  });
});
