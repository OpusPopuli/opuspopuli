import { DetailCrawlerService } from "../src/crawling/detail-crawler.service";
import { CALIFORNIA_TITLE_AND_SUMMARY_CONFIG } from "./fixtures/california-markers";

// Use type-only import — real ExtractionProvider needs NestJS DI
type ExtractionProvider = {
  fetchWithRetry: (
    url: string,
  ) => Promise<{ content: string; fromCache: boolean }>;
};
import {
  DataType,
  type DataSourceConfig,
  type RawExtractionResult,
  type ILLMProvider,
} from "@opuspopuli/common";

// Mock NestJS decorators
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

// Mock extraction provider module to avoid NestJS DI issues
jest.mock("@opuspopuli/extraction-provider", () => ({
  ExtractionProvider: jest.fn(),
}));

// The crawler injects the prompt client (#1644); the real one needs NestJS DI.
jest.mock("../src/analysis/prompt-client.service", () => ({
  PromptClientService: jest.fn(),
}));

function createSource(
  overrides: Partial<DataSourceConfig> = {},
): DataSourceConfig {
  return {
    url: "https://example.com/propositions",
    dataType: DataType.PROPOSITIONS,
    contentGoal: "Extract ballot measures with full text",
    ...overrides,
  };
}

function createRawResult(
  items: Record<string, unknown>[],
): RawExtractionResult {
  return {
    items,
    success: items.length > 0,
    warnings: [],
    errors: [],
  };
}

function createMockExtraction(): jest.Mocked<ExtractionProvider> {
  return {
    fetchWithRetry: jest.fn().mockResolvedValue({
      content:
        "<html><body><main><p>Full bill text here about water policy reform.</p></main></body></html>",
      fromCache: false,
    }),
  } as unknown as jest.Mocked<ExtractionProvider>;
}

/**
 * prompt-service's `detail-extraction-plan`, faked: the text names the data
 * type and carries the page, so a test can see what the model was given.
 */
const PLAN_PROMPT_HASH = "a1".repeat(32);
function createMockPromptClient() {
  return {
    getDetailExtractionPlanPrompt: jest.fn(
      async (p: { dataType: string; contentGoal: string; html: string }) => ({
        promptText: `PLAN ${p.dataType} / ${p.contentGoal}\n${p.html}`,
        promptHash: PLAN_PROMPT_HASH,
        promptVersion: "v1",
      }),
    ),
  };
}

function newCrawler(
  extraction: unknown,
  promptClient: unknown = createMockPromptClient(),
): DetailCrawlerService {
  return new DetailCrawlerService(extraction as never, promptClient as never);
}

function createMockLlm(): jest.Mocked<ILLMProvider> {
  return {
    generate: jest.fn().mockResolvedValue({
      text: '{"fullText": "main p"}',
      tokensUsed: 50,
    }),
    getName: jest.fn().mockReturnValue("mock"),
    getModelName: jest.fn().mockReturnValue("mock-model"),
  } as unknown as jest.Mocked<ILLMProvider>;
}

describe("DetailCrawlerService", () => {
  let crawler: DetailCrawlerService;
  let mockExtraction: jest.Mocked<ExtractionProvider>;
  let mockLlm: jest.Mocked<ILLMProvider>;

  beforeEach(() => {
    mockExtraction = createMockExtraction();
    mockLlm = createMockLlm();
    crawler = newCrawler(mockExtraction as any);
  });

  describe("enrichSummaries — the region's title-and-summary (#1560)", () => {
    const AG_TEXT =
      "July 14, 2026 Initiative 26-0004 The Attorney General of California " +
      "has prepared the following title and summary of the chief purpose and " +
      "points of the proposed measure: REPEALS OPEN PRIMARY. INITIATIVE " +
      "CONSTITUTIONAL AMENDMENT. " +
      "Repeals the law adopted by voters in 2010 and requires a new process. ".repeat(
        6,
      );
    const items = () =>
      createRawResult([
        {
          externalId: "26-0004",
          summaryUrl: "https://example.com/initiatives/26-0004.pdf",
        },
      ]);

    it("reads a summary by the source's declared preamble", async () => {
      // A .pdf is read through the extraction provider's PDF text path.
      (mockExtraction as unknown as Record<string, jest.Mock>).fetchPdfText =
        jest.fn().mockResolvedValue({ text: AG_TEXT });

      const result = await crawler.enrichSummaries(
        items(),
        createSource({ titleAndSummary: CALIFORNIA_TITLE_AND_SUMMARY_CONFIG }),
      );

      expect(result.warnings).toEqual([]);
      expect(String(result.items[0].summary)).toMatch(/^REPEALS OPEN PRIMARY/);
    });

    it("fetches nothing for a source that declares no preamble", async () => {
      const result = await crawler.enrichSummaries(items(), createSource());

      expect(mockExtraction.fetchWithRetry).not.toHaveBeenCalled();
      expect(
        (mockExtraction as unknown as Record<string, jest.Mock | undefined>)
          .fetchPdfText,
      ).toBeUndefined();
      expect(result.items[0].summary).toBeUndefined();
      expect(result.warnings.join(" ")).toMatch(
        /declares no titleAndSummary\.preamble/,
      );
    });
  });

  describe("enrichItems", () => {
    it("should fetch detail pages and merge content into items", async () => {
      const rawResult = createRawResult([
        {
          externalId: "prop-1",
          title: "Water Policy",
          detailUrl: "https://example.com/prop/1",
        },
        {
          externalId: "prop-2",
          title: "Education Act",
          detailUrl: "https://example.com/prop/2",
        },
      ]);

      const result = await crawler.enrichItems(
        rawResult,
        createSource(),
        mockLlm,
      );

      expect(result.items[0].fullText).toContain("Full bill text");
      expect(result.items[1].fullText).toContain("Full bill text");
      expect(mockExtraction.fetchWithRetry).toHaveBeenCalledTimes(2);
      expect(mockLlm.generate).toHaveBeenCalledTimes(1); // AI called once only
    });

    describe("the network lane (propositions Phase B)", () => {
      const items = (n: number) =>
        Array.from({ length: n }, (_, i) => ({
          externalId: `prop-${i}`,
          title: `Measure ${i}`,
          detailUrl: `https://example.com/prop/${i}`,
        }));

      /** Fetches that take `ms` and record how many overlap. */
      const timedFetches = (ms: number) => {
        const seen = { active: 0, peak: 0, order: [] as string[] };
        mockExtraction.fetchWithRetry.mockImplementation(
          async (url: string) => {
            seen.order.push(url);
            seen.active++;
            seen.peak = Math.max(seen.peak, seen.active);
            await new Promise((r) => setTimeout(r, ms));
            seen.active--;
            return {
              content:
                "<html><body><main><p>Full text.</p></main></body></html>",
              fromCache: false,
            } as never;
          },
        );
        return seen;
      };

      afterEach(() => {
        delete process.env.NETWORK_LANE_CONCURRENCY;
      });

      it("derives the plan once, from the first page alone, then fetches the rest concurrently", async () => {
        process.env.NETWORK_LANE_CONCURRENCY = "3";
        const seen = timedFetches(20);

        const result = await crawler.enrichItems(
          createRawResult(items(7)),
          createSource(),
          mockLlm,
        );

        // An LLM-derived plan, derived once — not once per concurrent item.
        expect(mockLlm.generate).toHaveBeenCalledTimes(1);
        // The first page ran alone, before any other started.
        expect(seen.order[0]).toBe("https://example.com/prop/0");
        expect(seen.peak).toBe(3);
        expect(result.items.every((item) => item.fullText)).toBe(true);
      });

      it("keeps going serially until a page yields a plan, when the first fetch fails", async () => {
        process.env.NETWORK_LANE_CONCURRENCY = "4";
        timedFetches(1);
        mockExtraction.fetchWithRetry.mockRejectedValueOnce(new Error("503"));

        const result = await crawler.enrichItems(
          createRawResult(items(5)),
          createSource(),
          mockLlm,
        );

        expect(mockLlm.generate).toHaveBeenCalledTimes(1);
        expect(result.warnings.some((w) => w.includes("503"))).toBe(true);
        expect(result.items.slice(1).every((item) => item.fullText)).toBe(true);
      });

      it("adds no fixed pause on top of the rate limiter", async () => {
        process.env.NETWORK_LANE_CONCURRENCY = "1";
        timedFetches(1);
        const started = Date.now();

        await crawler.enrichItems(
          createRawResult(items(6)),
          createSource(),
          mockLlm,
        );

        // Six serial fetches used to carry five 500 ms pauses (2.5 s).
        expect(Date.now() - started).toBeLessThan(1000);
      });
    });

    it("should pass through items without detailUrl unchanged", async () => {
      const rawResult = createRawResult([
        { externalId: "prop-1", title: "No Detail Link" },
      ]);

      const result = await crawler.enrichItems(
        rawResult,
        createSource(),
        mockLlm,
      );

      expect(result.items[0]).toEqual({
        externalId: "prop-1",
        title: "No Detail Link",
      });
      expect(mockExtraction.fetchWithRetry).not.toHaveBeenCalled();
    });

    it("should handle mixed items (some with detailUrl, some without)", async () => {
      const rawResult = createRawResult([
        {
          externalId: "prop-1",
          title: "Has Link",
          detailUrl: "https://example.com/1",
        },
        { externalId: "prop-2", title: "No Link" },
      ]);

      const result = await crawler.enrichItems(
        rawResult,
        createSource(),
        mockLlm,
      );

      expect(result.items[0].fullText).toBeDefined();
      expect(result.items[1].fullText).toBeUndefined();
    });

    it("should handle detail page fetch failure gracefully (soft failure)", async () => {
      mockExtraction.fetchWithRetry.mockRejectedValue(
        new Error("Connection timeout"),
      );

      const rawResult = createRawResult([
        {
          externalId: "prop-1",
          title: "Test",
          detailUrl: "https://example.com/1",
        },
      ]);

      const result = await crawler.enrichItems(
        rawResult,
        createSource(),
        mockLlm,
      );

      // Item should still be present (with listing data only)
      expect(result.items[0].externalId).toBe("prop-1");
      expect(result.items[0].fullText).toBeUndefined();
      expect(result.warnings).toEqual(
        expect.arrayContaining([expect.stringContaining("Connection timeout")]),
      );
    });

    // #1642: a failed AI plan on an HTML page used to be read as "text
    // mode", and the page — markup and all — was stored as the content.
    it("stores nothing, and says so, when the AI plan fails on an HTML page", async () => {
      mockLlm.generate.mockRejectedValue(new Error("LLM unavailable"));

      const result = await crawler.enrichItems(
        createRawResult([
          {
            externalId: "prop-1",
            title: "Test",
            detailUrl: "https://example.com/1",
          },
        ]),
        createSource(),
        mockLlm,
      );

      expect(result.items[0].fullText).toBeUndefined();
      expect(JSON.stringify(result.items)).not.toMatch(/<\/?[a-z]+[\s>]/i);
      expect(result.warnings).toEqual(
        expect.arrayContaining([
          expect.stringContaining(
            "No extraction plan for https://example.com/1",
          ),
        ]),
      );
      expect(result.warnings.join(" ")).toContain("LLM unavailable");
    });

    it("tries the next page after a failed plan, and keeps the plan it finds", async () => {
      mockLlm.generate
        .mockRejectedValueOnce(new Error("timeout"))
        .mockResolvedValue({ text: '{"fullText": "main p"}', tokensUsed: 5 });

      const result = await crawler.enrichItems(
        createRawResult([
          { externalId: "p-1", detailUrl: "https://example.com/1" },
          { externalId: "p-2", detailUrl: "https://example.com/2" },
          { externalId: "p-3", detailUrl: "https://example.com/3" },
        ]),
        createSource(),
        mockLlm,
      );

      expect(mockLlm.generate).toHaveBeenCalledTimes(2);
      expect(result.items[0].fullText).toBeUndefined();
      expect(result.items[1].fullText).toContain("water policy");
      expect(result.items[2].fullText).toContain("water policy");
    });

    it("treats an answer that is not a field-to-selector map as a failed plan", async () => {
      mockLlm.generate.mockResolvedValue({
        text: '{"fullText": ["main p"]}',
        tokensUsed: 5,
      });

      const result = await crawler.enrichItems(
        createRawResult([
          { externalId: "p-1", detailUrl: "https://example.com/1" },
        ]),
        createSource(),
        mockLlm,
      );

      expect(result.items[0].fullText).toBeUndefined();
      expect(result.warnings.join(" ")).toContain(
        "not a field-to-selector map",
      );
    });

    it("reads a later HTML page as text once the first page set text mode", async () => {
      mockExtraction.fetchWithRetry
        .mockResolvedValueOnce({
          content: "Plain text measure.",
          fromCache: false,
        })
        .mockResolvedValueOnce({
          content:
            "<html><body><nav>Menu</nav><main><p>Second measure.</p></main></body></html>",
          fromCache: false,
        });

      const result = await crawler.enrichItems(
        createRawResult([
          { externalId: "p-1", detailUrl: "https://example.com/1" },
          { externalId: "p-2", detailUrl: "https://example.com/2" },
        ]),
        createSource(),
        mockLlm,
      );

      expect(mockLlm.generate).not.toHaveBeenCalled();
      expect(result.items[0].fullText).toBe("Plain text measure.");
      expect(result.items[1].fullText).toBe("Second measure.");
    });

    it("stops asking after three failed plans, and reads no more pages", async () => {
      mockLlm.generate.mockRejectedValue(new Error("model offline"));
      const items = Array.from({ length: 6 }, (_, i) => ({
        externalId: `p-${i}`,
        detailUrl: `https://example.com/${i}`,
      }));

      const result = await crawler.enrichItems(
        createRawResult(items),
        createSource(),
        mockLlm,
      );

      expect(mockLlm.generate).toHaveBeenCalledTimes(3);
      expect(mockExtraction.fetchWithRetry).toHaveBeenCalledTimes(3);
      expect(result.items.every((i) => i.fullText === undefined)).toBe(true);
      expect(result.warnings).toEqual(
        expect.arrayContaining([
          "No extraction plan after 3 attempts; 3 remaining detail page(s) " +
            "not read for https://example.com/propositions",
        ]),
      );
    });

    it("should not overwrite existing item fields with detail content", async () => {
      const rawResult = createRawResult([
        {
          externalId: "prop-1",
          title: "Original Title",
          fullText: "Already has full text",
          detailUrl: "https://example.com/1",
        },
      ]);

      const result = await crawler.enrichItems(
        rawResult,
        createSource(),
        mockLlm,
      );

      // Existing fullText should NOT be overwritten
      expect(result.items[0].fullText).toBe("Already has full text");
    });

    it("should warn when items exceed MAX_DETAIL_PAGES limit", () => {
      // The MAX_DETAIL_PAGES limit is 500. Verify the warning is added
      // by checking rawResult.warnings synchronously after the slice.
      const items = Array.from({ length: 505 }, (_, i) => ({
        externalId: `prop-${i}`,
        title: `Prop ${i}`,
        detailUrl: `https://example.com/${i}`,
      }));

      const rawResult = createRawResult(items);

      // Start enrichment but don't await — we only need the sync warning
      mockExtraction.fetchWithRetry.mockReturnValue(
        new Promise(() => {}), // Never resolves — prevents crawling
      );
      crawler.enrichItems(rawResult, createSource(), mockLlm);

      // Warning is added synchronously before async crawling starts
      expect(rawResult.warnings).toEqual(
        expect.arrayContaining([
          expect.stringContaining("Only enriching first 500"),
        ]),
      );
    });

    it("should derive correct default fields per data type", async () => {
      // A text page (not HTML) is read whole into the type's default field.
      mockExtraction.fetchWithRetry.mockResolvedValue({
        content: "Minutes of the regular meeting. Roll call.",
        fromCache: false,
      } as any);

      // Test meetings
      const meetingResult = createRawResult([
        { externalId: "m-1", detailUrl: "https://example.com/m/1" },
      ]);
      await crawler.enrichItems(
        meetingResult,
        createSource({ dataType: DataType.MEETINGS }),
        mockLlm,
      );
      expect(meetingResult.items[0].minutes).toBeDefined();

      // Test representatives
      mockExtraction.fetchWithRetry.mockResolvedValue({
        content: "Bio content here.",
        fromCache: false,
      } as any);

      const repResult = createRawResult([
        { externalId: "r-1", detailUrl: "https://example.com/r/1" },
      ]);
      await crawler.enrichItems(
        repResult,
        createSource({ dataType: DataType.REPRESENTATIVES }),
        mockLlm,
      );
      expect(repResult.items[0].bio).toBeDefined();
    });

    it("should detect PDF detail pages by .pdf extension and use the binary-safe fetchPdfText path", async () => {
      // The .pdf extension shortcuts to fetchPdfText — the old
      // `fetchWithRetry → Buffer.from(content, "binary")` path
      // silently mangled real PDFs (UTF-8 decode is irreversible
      // for non-ASCII bytes). See ExtractionProvider.fetchPdfText.
      (mockExtraction as any).fetchPdfText = jest.fn().mockResolvedValue({
        text: "Full text of the water policy reform bill.",
      });

      const rawResult = createRawResult([
        {
          externalId: "prop-1",
          title: "Water Policy",
          detailUrl:
            "https://elections.cdn.sos.ca.gov/ballot-measures/pdf/sb-42.pdf",
        },
      ]);

      const result = await crawler.enrichItems(
        rawResult,
        createSource(),
        mockLlm,
      );

      expect(result.items[0].fullText).toBe(
        "Full text of the water policy reform bill.",
      );
      expect((mockExtraction as any).fetchPdfText).toHaveBeenCalledWith(
        "https://elections.cdn.sos.ca.gov/ballot-measures/pdf/sb-42.pdf",
        {},
      );
      // Should NOT have used the broken text-fetch path
      expect(mockExtraction.fetchWithRetry).not.toHaveBeenCalled();
    });

    it("should detect PDF by content prefix on non-.pdf URLs and refetch as bytes", async () => {
      // For URLs that don't advertise .pdf but turn out to serve a PDF
      // (content-sniffed): the first fetchWithRetry's text body is already
      // mangled, so we re-fetch via fetchPdfText to get clean bytes.
      mockExtraction.fetchWithRetry.mockResolvedValue({
        content: "%PDF-1.7 some binary pdf data",
        fromCache: false,
      } as any);
      (mockExtraction as any).fetchPdfText = jest
        .fn()
        .mockResolvedValue({ text: "Extracted PDF text content." });

      const rawResult = createRawResult([
        {
          externalId: "prop-1",
          title: "Test",
          detailUrl: "https://example.com/document/12345",
        },
      ]);

      await crawler.enrichItems(rawResult, createSource(), mockLlm);

      expect(rawResult.items[0].fullText).toBe("Extracted PDF text content.");
      // Sniffed PDFs trigger a second fetch as bytes
      expect((mockExtraction as any).fetchPdfText).toHaveBeenCalledWith(
        "https://example.com/document/12345",
        {},
      );
    });
  });

  describe("resolveUrl", () => {
    it("should resolve relative URLs against the base URL", () => {
      expect(
        DetailCrawlerService.resolveUrl(
          "/assemblymembers/30",
          "https://www.assembly.ca.gov/assemblymembers",
        ),
      ).toBe("https://www.assembly.ca.gov/assemblymembers/30");
    });

    it("should return absolute URLs unchanged", () => {
      expect(
        DetailCrawlerService.resolveUrl(
          "https://example.com/page",
          "https://other.com",
        ),
      ).toBe("https://example.com/page");
    });

    it("should handle paths relative to the domain root", () => {
      expect(
        DetailCrawlerService.resolveUrl(
          "/senators/district-5",
          "https://www.senate.ca.gov/senators",
        ),
      ).toBe("https://www.senate.ca.gov/senators/district-5");
    });

    it("should return original URL if resolution fails", () => {
      expect(
        DetailCrawlerService.resolveUrl(":::invalid", "also-invalid"),
      ).toBe(":::invalid");
    });
  });

  describe("structured field extraction (detailFields config)", () => {
    it("should use config-declared detailFields instead of AI derivation", async () => {
      const detailHtml = `<html><body>
        <div class="office-card"><h3>Capitol</h3><p class="phone">555-1000</p></div>
        <div class="office-card"><h3>District</h3><p class="phone">555-2000</p></div>
        <a class="website" href="https://example.gov">Website</a>
      </body></html>`;

      mockExtraction.fetchWithRetry.mockResolvedValue({
        content: detailHtml,
        fromCache: false,
      });

      const source = createSource({
        dataType: DataType.REPRESENTATIVES,
        contentGoal: "Extract representatives",
        detailFields: {
          "contactInfo.website": "a.website|attr:href",
          "contactInfo.offices": {
            selector: ".office-card",
            children: {
              name: "h3",
              phone: ".phone",
            },
            multiple: true,
          },
        },
      });

      const rawResult = createRawResult([
        {
          externalId: "rep-1",
          name: "Test Rep",
          detailUrl: "https://example.com/rep/1",
        },
      ]);

      await crawler.enrichItems(rawResult, source, mockLlm);

      // AI should NOT be called when detailFields is provided
      expect(mockLlm.generate).not.toHaveBeenCalled();

      // Structured offices should be extracted
      const contactInfo = rawResult.items[0].contactInfo as Record<
        string,
        unknown
      >;
      expect(contactInfo).toBeDefined();
      expect(contactInfo.website).toBe("https://example.gov");

      const offices = contactInfo.offices as Record<string, string>[];
      expect(offices).toHaveLength(2);
      expect(offices[0]).toEqual({ name: "Capitol", phone: "555-1000" });
      expect(offices[1]).toEqual({ name: "District", phone: "555-2000" });
    });

    it("should handle simple string selectors alongside structured configs", async () => {
      const detailHtml = `<html><body>
        <p class="bio">A great representative.</p>
        <div class="office"><span class="name">Main Office</span><span class="addr">123 Main St</span></div>
      </body></html>`;

      mockExtraction.fetchWithRetry.mockResolvedValue({
        content: detailHtml,
        fromCache: false,
      });

      const source = createSource({
        dataType: DataType.REPRESENTATIVES,
        contentGoal: "Extract representatives",
        detailFields: {
          bio: ".bio",
          "contactInfo.offices": {
            selector: ".office",
            children: { name: ".name", address: ".addr" },
            multiple: true,
          },
        },
      });

      const rawResult = createRawResult([
        {
          externalId: "rep-1",
          name: "Test",
          detailUrl: "https://example.com/1",
        },
      ]);

      await crawler.enrichItems(rawResult, source, mockLlm);

      expect(rawResult.items[0].bio).toBe("A great representative.");
      const contactInfo = rawResult.items[0].contactInfo as Record<
        string,
        unknown
      >;
      const offices = contactInfo.offices as Record<string, string>[];
      expect(offices).toHaveLength(1);
      expect(offices[0]).toEqual({
        name: "Main Office",
        address: "123 Main St",
      });
    });

    it("should support _text child selector to grab full element text", async () => {
      const detailHtml = `<html><body>
        <div class="office">Capitol Office, 1021 O Street, Sacramento, CA 95814; (916) 651-4001</div>
        <div class="office">District Office, 100 Main St, Redding, CA 96001; (530) 224-7001</div>
      </body></html>`;

      mockExtraction.fetchWithRetry.mockResolvedValue({
        content: detailHtml,
        fromCache: false,
      });

      const source = createSource({
        dataType: DataType.REPRESENTATIVES,
        contentGoal: "Extract representatives",
        detailFields: {
          "contactInfo.offices": {
            selector: ".office",
            children: { fullAddress: "_text" },
            multiple: true,
          },
        },
      });

      const rawResult = createRawResult([
        {
          externalId: "rep-1",
          name: "Test",
          detailUrl: "https://example.com/1",
        },
      ]);

      await crawler.enrichItems(rawResult, source, mockLlm);

      const contactInfo = rawResult.items[0].contactInfo as Record<
        string,
        unknown
      >;
      const offices = contactInfo.offices as Record<string, string>[];
      expect(offices).toHaveLength(2);
      expect(offices[0].fullAddress).toContain("Capitol Office");
      expect(offices[1].fullAddress).toContain("District Office");
    });

    it("should support _regex child selector to extract with regex", async () => {
      const detailHtml = `<html><body>
        <div class="office">Capitol 1021 O Street Sacramento, CA 95814 Phone: (916) 651-4001 E-mail: senator@senate.ca.gov</div>
      </body></html>`;

      mockExtraction.fetchWithRetry.mockResolvedValue({
        content: detailHtml,
        fromCache: false,
      });

      const source = createSource({
        dataType: DataType.REPRESENTATIVES,
        contentGoal: "Extract representatives",
        detailFields: {
          "contactInfo.offices": {
            selector: ".office",
            children: {
              phone: "_regex:Phone:\\s*([\\d()\\s-]+)",
              email: "_regex:E-mail:\\s*([\\w.+-]+@[\\w.-]+)",
            },
            multiple: true,
          },
        },
      });

      const rawResult = createRawResult([
        {
          externalId: "rep-1",
          name: "Test",
          detailUrl: "https://example.com/1",
        },
      ]);

      await crawler.enrichItems(rawResult, source, mockLlm);

      const contactInfo = rawResult.items[0].contactInfo as Record<
        string,
        unknown
      >;
      const offices = contactInfo.offices as Record<string, string>[];
      expect(offices).toHaveLength(1);
      expect(offices[0].phone).toBe("(916) 651-4001");
      expect(offices[0].email).toBe("senator@senate.ca.gov");
    });
  });

  describe("source archiving (#1276)", () => {
    const ARCHIVE = {
      regionId: "us-ca",
      dataType: "propositions",
      manifestId: "manifest-1",
    };

    it("asks for the detail page to be archived", async () => {
      const rawResult = createRawResult([
        { externalId: "prop-1", detailUrl: "https://example.com/prop/1" },
      ]);

      await crawler.enrichItems(rawResult, createSource(), mockLlm, ARCHIVE);

      // Detail pages are where `fullText` comes from — the artifact a claim
      // cites. The context is threaded through four call layers, and if any
      // of them drops it archiving silently becomes a no-op with nothing
      // else failing, so it is asserted rather than assumed.
      expect(mockExtraction.fetchWithRetry).toHaveBeenCalledWith(
        "https://example.com/prop/1",
        { archive: ARCHIVE },
      );
    });

    it("asks for a detail PDF to be archived", async () => {
      (mockExtraction as any).fetchPdfText = jest
        .fn()
        .mockResolvedValue({ text: "Extracted PDF text." });
      const rawResult = createRawResult([
        { externalId: "prop-1", detailUrl: "https://example.com/prop/1.pdf" },
      ]);

      await crawler.enrichItems(rawResult, createSource(), mockLlm, ARCHIVE);

      expect((mockExtraction as any).fetchPdfText).toHaveBeenCalledWith(
        "https://example.com/prop/1.pdf",
        { archive: ARCHIVE },
      );
    });

    it("does not ask for archiving when no context is supplied", async () => {
      const rawResult = createRawResult([
        { externalId: "prop-1", detailUrl: "https://example.com/prop/1" },
      ]);

      await crawler.enrichItems(rawResult, createSource(), mockLlm);

      expect(mockExtraction.fetchWithRetry).toHaveBeenCalledWith(
        "https://example.com/prop/1",
        {},
      );
    });
  });
});

describe("declared detail-field misses (#1642)", () => {
  const repSource = (detailFields: Record<string, string>) =>
    createSource({
      url: "https://example.gov/board",
      dataType: DataType.REPRESENTATIVES,
      detailFields,
    });
  // Pages keyed by URL; a page missing from the map fails to fetch.
  const crawlerFor = (pages: Record<string, string>) => {
    const extraction = {
      fetchWithRetry: jest.fn(async (url: string) => {
        if (!(url in pages)) throw new Error("HTTP 503");
        return { content: pages[url], fromCache: false };
      }),
    };
    return newCrawler(extraction as never);
  };
  const items = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      externalId: `r-${i}`,
      detailUrl: `https://example.gov/d/${i}`,
    }));
  const page = (body: string) => `<html><body>${body}</body></html>`;
  const kinds = (result: RawExtractionResult) =>
    (result.selectorFailures ?? []).map((f) => [f.kind, f.field]);

  it("warns on one field empty on half the pages, and fails nothing", async () => {
    const crawler = crawlerFor({
      "https://example.gov/d/0": page(
        '<p class="bio">One</p><a href="mailto:a@x.gov">a</a>',
      ),
      "https://example.gov/d/1": page('<p class="bio">Two</p>'),
    });

    const result = await crawler.enrichItems(
      createRawResult(items(2)),
      repSource({ bio: ".bio", "contactInfo.email": "a[href^=mailto]" }),
      createMockLlm(),
    );

    expect(kinds(result)).toEqual([["detail_field_miss", "contactInfo.email"]]);
    expect(result.selectorFailures![0].missRatio).toBe(0.5);
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('"contactInfo.email" was empty on 50%'),
      ]),
    );
  });

  it("says nothing of a field empty on fewer than half", async () => {
    const crawler = crawlerFor({
      "https://example.gov/d/0": page('<p class="bio">One</p>'),
      "https://example.gov/d/1": page('<p class="bio">Two</p>'),
      "https://example.gov/d/2": page("<p>moved</p>"),
    });

    const result = await crawler.enrichItems(
      createRawResult(items(3)),
      repSource({ bio: ".bio" }),
      createMockLlm(),
    );

    expect(result.selectorFailures ?? []).toEqual([]);
  });

  it("adds detail_plan_miss when every declared field is empty on half", async () => {
    const crawler = crawlerFor({
      "https://example.gov/d/0": page("<p>redesigned</p>"),
      "https://example.gov/d/1": page("<p>redesigned</p>"),
    });

    const result = await crawler.enrichItems(
      createRawResult(items(2)),
      repSource({ bio: ".bio", photoUrl: "img.portrait|attr:src" }),
      createMockLlm(),
    );

    expect(kinds(result)).toEqual([
      ["detail_field_miss", "bio"],
      ["detail_field_miss", "photoUrl"],
      ["detail_plan_miss", undefined],
    ]);
    // A declared plan that matches nothing stores nothing (#1612).
    expect(result.items.every((i) => i.bio === undefined)).toBe(true);
  });

  it("counts an empty list as a miss", async () => {
    const crawler = crawlerFor({
      "https://example.gov/d/0": page("<p>none</p>"),
    });
    const source = createSource({
      dataType: DataType.REPRESENTATIVES,
      detailFields: {
        committees: { selector: ".committee", children: { name: "_text" } },
      } as never,
    });

    const result = await crawler.enrichItems(
      createRawResult(items(1)),
      source,
      createMockLlm(),
    );

    expect(kinds(result)).toContainEqual(["detail_plan_miss", undefined]);
  });

  it("does not count a page that failed to fetch", async () => {
    const crawler = crawlerFor({
      "https://example.gov/d/0": page('<p class="bio">One</p>'),
      // d/1 and d/2 fail to fetch
    });

    const result = await crawler.enrichItems(
      createRawResult(items(3)),
      repSource({ bio: ".bio" }),
      createMockLlm(),
    );

    expect(result.selectorFailures ?? []).toEqual([]);
    expect(result.warnings.filter((w) => w.includes("HTTP 503"))).toHaveLength(
      2,
    );
  });

  it("reports a selector that throws once, as an error, not again as a miss", async () => {
    const crawler = crawlerFor({
      "https://example.gov/d/0": page('<p class="bio">One</p>'),
    });

    const result = await crawler.enrichItems(
      createRawResult(items(1)),
      repSource({ bio: ".bio", photoUrl: "img[[[broken" }),
      createMockLlm(),
    );

    expect(kinds(result)).toEqual([["detail_field_error", "photoUrl"]]);
  });

  it("still fails the plan when its every field threw or missed", async () => {
    const crawler = crawlerFor({
      "https://example.gov/d/0": page("<p>redesigned</p>"),
    });

    const result = await crawler.enrichItems(
      createRawResult(items(1)),
      repSource({ bio: ".bio", photoUrl: "img[[[broken" }),
      createMockLlm(),
    );

    expect(kinds(result)).toEqual([
      ["detail_field_error", "photoUrl"],
      ["detail_field_miss", "bio"],
      ["detail_plan_miss", undefined],
    ]);
  });

  it("does not count a text page read whole under a declared plan", async () => {
    const crawler = crawlerFor({
      "https://example.gov/d/0": "A biography in plain text.",
    });

    const result = await crawler.enrichItems(
      createRawResult(items(1)),
      repSource({ bio: ".bio" }),
      createMockLlm(),
    );

    expect(result.selectorFailures ?? []).toEqual([]);
    expect(result.items[0].bio).toBe("A biography in plain text.");
  });

  it("still reads the secondary page after giving up on an AI plan", async () => {
    const bioPage = (i: number) => `https://member${i}.example.gov/bio`;
    const pages: Record<string, string> = {};
    for (let i = 0; i < 4; i++) {
      pages[`https://example.gov/d/${i}`] = page("<main>roster page</main>");
      pages[bioPage(i)] = page(`<div class="entry">Bio ${i}</div>`);
    }
    const crawler = crawlerFor(pages);
    const llm = createMockLlm();
    llm.generate.mockRejectedValue(new Error("model offline"));

    const result = await crawler.enrichItems(
      createRawResult(
        items(4).map((item, i) => ({
          ...item,
          contactInfo: { website: bioPage(i) },
        })),
      ),
      createSource({
        url: "https://example.gov/board",
        dataType: DataType.REPRESENTATIVES,
        secondaryDetail: {
          urlFrom: "contactInfo.website",
          fields: { bio: ".entry" },
        },
      }),
      llm,
    );

    expect(llm.generate).toHaveBeenCalledTimes(3);
    expect(result.items.map((i) => i.bio)).toEqual([
      "Bio 0",
      "Bio 1",
      "Bio 2",
      "Bio 3",
    ]);
  });

  it("does not count an AI-derived plan's misses", async () => {
    const crawler = crawlerFor({
      "https://example.gov/d/0": page("<main><p>Some text</p></main>"),
    });
    const llm = createMockLlm();
    llm.generate.mockResolvedValue({ text: '{"bio": ".nope"}', tokensUsed: 5 });

    const result = await crawler.enrichItems(
      createRawResult(items(1)),
      createSource({ dataType: DataType.REPRESENTATIVES }),
      llm,
    );

    expect(result.selectorFailures ?? []).toEqual([]);
  });
});

describe("detail field failure diagnostics (#966 W1)", () => {
  it("records a detail_field_error instead of silently swallowing an invalid selector", async () => {
    const mockExtraction = createMockExtraction();
    const mockLlm = createMockLlm();
    const crawler = newCrawler(mockExtraction as unknown as never);

    const raw = createRawResult([
      { title: "Measure A", detailUrl: "https://example.com/detail/a" },
      { title: "Measure B", detailUrl: "https://example.com/detail/b" },
    ]);
    const source = createSource({
      detailFields: {
        // Unclosed pseudo-class — Cheerio throws on parse
        fullText: "div:nth-child(",
        summary: "main p",
      },
    });

    const result = await crawler.enrichItems(raw, source, mockLlm);

    const failure = (result.selectorFailures ?? []).find(
      (f) => f.kind === "detail_field_error",
    );
    expect(failure).toBeDefined();
    expect(failure!.field).toBe("fullText");
    expect(failure!.selector).toBe("div:nth-child(");
    expect(result.warnings.some((w) => w.includes('"fullText"'))).toBe(true);
    // The valid selector still extracted
    expect(result.items[0].summary).toBeDefined();
  });

  it("records a broken selector once, not once per enriched item", async () => {
    const mockExtraction = createMockExtraction();
    const mockLlm = createMockLlm();
    const crawler = newCrawler(mockExtraction as unknown as never);

    const raw = createRawResult([
      { title: "A", detailUrl: "https://example.com/a" },
      { title: "B", detailUrl: "https://example.com/b" },
      { title: "C", detailUrl: "https://example.com/c" },
    ]);
    const source = createSource({
      detailFields: { fullText: "div:nth-child(" },
    });

    const result = await crawler.enrichItems(raw, source, mockLlm);

    expect(
      (result.selectorFailures ?? []).filter(
        (f) => f.kind === "detail_field_error",
      ),
    ).toHaveLength(1);
  });
});

// ─── secondaryDetail (#1383) ──────────────────────────────────────────────────

describe("DetailCrawlerService secondaryDetail", () => {
  const PRIMARY = "https://www.assembly.ca.gov/assemblymembers/04";
  const CAUCUS = "https://a04.asmdc.org/";
  const BIO_PAGE = "https://a04.asmdc.org/biography";

  const primaryHtml =
    '<html><body><a class="website" href="https://a04.asmdc.org/">Site</a>' +
    '<div class="committees">Agriculture</div></body></html>';
  const bioHtml =
    "<html><body><div class='entry-content'>" +
    "Elected in 2016, she served as the first female mayor of Winters." +
    "</div></body></html>";

  /** Routes by URL so a test can tell the primary page from the secondary. */
  const routingExtraction = (
    routes: Record<string, string | Error>,
  ): jest.Mocked<ExtractionProvider> =>
    ({
      fetchWithRetry: jest.fn(async (url: string) => {
        const hit = routes[url];
        if (hit === undefined) throw new Error(`unrouted url: ${url}`);
        if (hit instanceof Error) throw hit;
        return { content: hit, fromCache: false };
      }),
    }) as unknown as jest.Mocked<ExtractionProvider>;

  const repSource = (
    secondary?: DataSourceConfig["secondaryDetail"],
  ): DataSourceConfig =>
    createSource({
      url: "https://www.assembly.ca.gov/assemblymembers",
      dataType: DataType.REPRESENTATIVES,
      detailFields: { "contactInfo.website": "a.website|attr:href" },
      secondaryDetail: secondary,
    });

  const bioConfig = {
    urlFrom: "contactInfo.website",
    urlSuffix: "biography",
    fields: { bio: ".entry-content" },
  };

  // San Mateo: each district page links its biography from its own menu,
  // root-relative ("/district-1/about-jackie-speier").
  it("resolves a relative secondary link against the primary page", async () => {
    const district = "https://www.smcgov.org/district-1";
    const about = "https://www.smcgov.org/district-1/about-jackie-speier";
    const extraction = routingExtraction({
      [district]:
        '<html><body><nav class="sub-nav"><a href="/district-1/about-jackie-speier">' +
        "Biography</a></nav></body></html>",
      [about]:
        "<html><body><div class='field--name-body'>Jackie Speier represents " +
        "District 1.</div></body></html>",
    });
    const crawler = newCrawler(extraction as any);

    const result = await crawler.enrichItems(
      createRawResult([{ externalId: "sup-1", detailUrl: district }]),
      createSource({
        url: "https://www.smcgov.org/bos",
        dataType: DataType.REPRESENTATIVES,
        detailFields: {
          bioPageUrl: 'nav.sub-nav a:contains("Biography")|attr:href',
        },
        secondaryDetail: {
          urlFrom: "bioPageUrl",
          fields: { bio: ".field--name-body" },
        },
      }),
      createMockLlm(),
    );

    expect(extraction.fetchWithRetry).toHaveBeenCalledWith(
      about,
      expect.anything(),
    );
    expect(result.items[0].bio).toBe("Jackie Speier represents District 1.");
  });

  // A bio set in paragraphs on the page was stored as one line, which the
  // representative page showed as a wall of text (#1617).
  it("keeps a bio's paragraphs, and keeps other fields on one line", async () => {
    const page = "https://example.gov/member";
    const extraction = routingExtraction({
      [page]:
        "<html><body><h2 class='role'>Supervisor,\n District 1</h2>" +
        "<div class='bio'><h3>About Ana</h3><p>Ana grew up\n here.</p>" +
        "<p>She was elected in 2020.</p></div></body></html>",
    });
    const crawler = newCrawler(extraction as any);

    const result = await crawler.enrichItems(
      createRawResult([{ externalId: "a", detailUrl: page }]),
      createSource({
        url: "https://example.gov/board",
        dataType: DataType.REPRESENTATIVES,
        detailFields: { bio: ".bio", title: ".role" },
      }),
      createMockLlm(),
    );

    expect(result.items[0].bio).toBe(
      "About Ana\n\nAna grew up here.\n\nShe was elected in 2020.",
    );
    expect(result.items[0].title).toBe("Supervisor, District 1");
  });

  it("fetches the secondary page and fills the field the primary lacked", async () => {
    const extraction = routingExtraction({
      [PRIMARY]: primaryHtml,
      [BIO_PAGE]: bioHtml,
    });
    const crawler = newCrawler(extraction as any);
    const rawResult = createRawResult([
      { externalId: "ca-assembly-4", detailUrl: PRIMARY },
    ]);

    const result = await crawler.enrichItems(
      rawResult,
      repSource(bioConfig),
      createMockLlm(),
    );

    expect(result.items[0].bio).toContain("first female mayor of Winters");
    expect(extraction.fetchWithRetry).toHaveBeenCalledWith(
      BIO_PAGE,
      expect.anything(),
    );
  });

  // D2. The primary page is the authoritative roster record. A looser
  // secondary selector must not be able to clobber it — remove the
  // absent-only merge and this fails.
  it("never overwrites a field the primary already produced", async () => {
    const extraction = routingExtraction({
      [PRIMARY]: primaryHtml,
      [BIO_PAGE]:
        "<html><body><div class='entry-content'>SECONDARY VALUE</div></body></html>",
    });
    const crawler = newCrawler(extraction as any);
    const rawResult = createRawResult([
      { externalId: "ca-assembly-4", detailUrl: PRIMARY, bio: "PRIMARY VALUE" },
    ]);

    const result = await crawler.enrichItems(
      rawResult,
      repSource(bioConfig),
      createMockLlm(),
    );

    expect(result.items[0].bio).toBe("PRIMARY VALUE");
  });

  // D3. A bio we could not fetch must not cost us the committees we did.
  it("isolates a secondary failure and keeps primary enrichment", async () => {
    const extraction = routingExtraction({
      [PRIMARY]: primaryHtml,
      [BIO_PAGE]: new Error("403 Forbidden"),
    });
    const crawler = newCrawler(extraction as any);
    const rawResult = createRawResult([
      { externalId: "ca-assembly-4", detailUrl: PRIMARY },
    ]);

    const result = await crawler.enrichItems(
      rawResult,
      repSource(bioConfig),
      createMockLlm(),
    );

    expect(result.items[0].bio).toBeUndefined();
    expect(
      (result.items[0].contactInfo as Record<string, unknown>).website,
    ).toBe(CAUCUS);
    expect(result.warnings.some((w) => w.includes("403 Forbidden"))).toBe(true);
  });

  // Both forms occur live: one rep's stored website has no trailing slash.
  it("joins the suffix with exactly one slash either way", async () => {
    for (const base of ["https://a04.asmdc.org/", "https://a04.asmdc.org"]) {
      const html = `<html><body><a class="website" href="${base}">S</a></body></html>`;
      const extraction = routingExtraction({
        [PRIMARY]: html,
        [BIO_PAGE]: bioHtml,
      });
      const crawler = newCrawler(extraction as any);

      const result = await crawler.enrichItems(
        createRawResult([{ externalId: "r", detailUrl: PRIMARY }]),
        repSource(bioConfig),
        createMockLlm(),
      );

      expect(result.items[0].bio).toContain("first female mayor");
    }
  });

  // A rep with no website is not an error. Warning on it would fire for every
  // such row and train the operator to ignore the channel.
  it("skips silently when the urlFrom field is absent", async () => {
    const extraction = routingExtraction({
      [PRIMARY]: "<html><body><div>no website link</div></body></html>",
    });
    const crawler = newCrawler(extraction as any);

    const result = await crawler.enrichItems(
      createRawResult([{ externalId: "r", detailUrl: PRIMARY }]),
      repSource(bioConfig),
      createMockLlm(),
    );

    // NO secondary fetch happened and nothing warned about one. The primary
    // page's declared website selector did miss, and since #1642 says so.
    expect(extraction.fetchWithRetry).toHaveBeenCalledTimes(1);
    expect(result.warnings.filter((w) => /secondary/i.test(w))).toEqual([]);
  });

  // The strict counterpart: a secondary page that loads but whose selectors
  // miss must produce nothing and SAY so, rather than dumping nav and footer
  // into the biography the way the primary path's fallback would.
  it("warns and stores nothing when secondary selectors match nothing", async () => {
    const extraction = routingExtraction({
      [PRIMARY]: primaryHtml,
      [BIO_PAGE]: "<html><body><nav>Home About Contact</nav></body></html>",
    });
    const crawler = newCrawler(extraction as any);

    const result = await crawler.enrichItems(
      createRawResult([{ externalId: "r", detailUrl: PRIMARY }]),
      repSource(bioConfig),
      createMockLlm(),
    );

    expect(result.items[0].bio).toBeUndefined();
    expect(result.warnings.some((w) => w.includes("matched nothing"))).toBe(
      true,
    );
  });

  // Found empirically, not by reasoning: on a04.asmdc.org/biography the looser
  // `.field--name-body` selector matches three elements and the FIRST is
  // empty. A keys-only check sees `{ bio: "" }`, warns about nothing, and
  // leaves the field silently unset — the worst of both.
  it("treats an empty extraction as a miss, not a hit", async () => {
    const extraction = routingExtraction({
      [PRIMARY]: primaryHtml,
      [BIO_PAGE]:
        "<html><body><div class='entry-content'>   </div></body></html>",
    });
    const crawler = newCrawler(extraction as any);

    const result = await crawler.enrichItems(
      createRawResult([{ externalId: "r", detailUrl: PRIMARY }]),
      repSource(bioConfig),
      createMockLlm(),
    );

    expect(result.items[0].bio).toBeUndefined();
    expect(result.warnings.some((w) => w.includes("matched nothing"))).toBe(
      true,
    );
  });

  // #1612. The declared plan misses on this page (no website link), and a
  // text-dump fallback would store the page body as the bio — which the
  // absent-only merge would then keep over the real biography.
  it("does not dump page text when a declared plan matches nothing", async () => {
    const extraction = routingExtraction({
      [PRIMARY]:
        "<html><body><main>Constituent cases resolved: 960 About Filter " +
        "Updates Clear Apply</main></body></html>",
      [BIO_PAGE]: bioHtml,
    });
    const crawler = newCrawler(extraction as any);
    const rawResult = createRawResult([
      {
        externalId: "ca-assembly-4",
        detailUrl: PRIMARY,
        contactInfo: { website: CAUCUS },
      },
    ]);

    const result = await crawler.enrichItems(
      rawResult,
      repSource(bioConfig),
      createMockLlm(),
    );

    expect(result.items[0].bio).toContain("first female mayor of Winters");
    expect(result.items[0].bio).not.toContain("Constituent cases");
  });

  // An empty declared plan fell through to the main-content text dump, which
  // stored San Mateo's district page markup as every supervisor's bio.
  it("fetches no detail page when the source declares an empty plan", async () => {
    const extraction = routingExtraction({ [PRIMARY]: primaryHtml });
    const crawler = newCrawler(extraction as any);
    const item = { externalId: "r", contactInfo: { website: PRIMARY } };

    const result = await crawler.enrichItems(
      createRawResult([{ ...item, detailUrl: PRIMARY }]),
      createSource({
        url: "https://www.smcgov.org/bos",
        dataType: DataType.REPRESENTATIVES,
        detailFields: {},
      }),
      createMockLlm(),
    );

    expect(extraction.fetchWithRetry).not.toHaveBeenCalled();
    expect(result.items[0].bio).toBeUndefined();
  });

  it("still reads the secondary page when the primary plan is empty", async () => {
    const extraction = routingExtraction({
      [PRIMARY]: primaryHtml,
      [BIO_PAGE]: bioHtml,
    });
    const crawler = newCrawler(extraction as any);

    await crawler.enrichItems(
      createRawResult([
        {
          externalId: "r",
          detailUrl: PRIMARY,
          contactInfo: { website: CAUCUS },
        },
      ]),
      { ...repSource(bioConfig), detailFields: {} },
      createMockLlm(),
    );

    expect(extraction.fetchWithRetry).toHaveBeenCalled();
  });

  it("fetches nothing extra when no secondaryDetail is configured", async () => {
    const extraction = routingExtraction({ [PRIMARY]: primaryHtml });
    const crawler = newCrawler(extraction as any);

    await crawler.enrichItems(
      createRawResult([{ externalId: "r", detailUrl: PRIMARY }]),
      repSource(undefined),
      createMockLlm(),
    );

    expect(extraction.fetchWithRetry).toHaveBeenCalledTimes(1);
  });

  // Santa Cruz County: each district page sets the portrait as
  // src="/portals/0/County/BDS/…", which was stored relative and so resolved
  // against our own site (#1632).
  describe("relative links in detail fields (#1632)", () => {
    const page =
      "https://www.example-county.gov/Government/Board/District3.aspx";
    const enrich = async (
      html: string,
      detailFields: Record<string, string>,
    ) => {
      const crawler = newCrawler(routingExtraction({ [page]: html }) as any);
      const result = await crawler.enrichItems(
        createRawResult([{ externalId: "sup-3", detailUrl: page }]),
        createSource({
          url: "https://www.example-county.gov/Government/Board/ContactUs.aspx",
          dataType: DataType.REPRESENTATIVES,
          detailFields,
        }),
        createMockLlm(),
      );
      return result.items[0];
    };

    it("stores a site-relative src absolute, against the page it came from", async () => {
      const item = await enrich(
        '<html><body><img class="bdmemberpic" src="/portals/0/County/BDS/Cummings.jpg"></body></html>',
        { photoUrl: "img.bdmemberpic|attr:src" },
      );
      expect(item.photoUrl).toBe(
        "https://www.example-county.gov/portals/0/County/BDS/Cummings.jpg",
      );
    });

    it("resolves a page-relative href, and honours the page's <base href>", async () => {
      const item = await enrich(
        '<html><head><base href="https://cdn.example-county.gov/media/"></head>' +
          '<body><img src="d3.png"><a class="site" href="about.aspx">About</a></body></html>',
        { photoUrl: "img|attr:src", "contactInfo.website": "a.site|attr:href" },
      );
      expect(item.photoUrl).toBe("https://cdn.example-county.gov/media/d3.png");
      expect((item.contactInfo as Record<string, unknown>).website).toBe(
        "https://cdn.example-county.gov/media/about.aspx",
      );
    });

    it("leaves absolute links, other schemes and non-URL attributes as written", async () => {
      const item = await enrich(
        '<html><body><img src="https://photos.example.org/a.jpg" alt="/not/a/link">' +
          '<a class="mail" href="mailto:d3@example-county.gov">Email</a></body></html>',
        {
          photoUrl: "img|attr:src",
          photoAlt: "img|attr:alt",
          "contactInfo.email": "a.mail|attr:href",
        },
      );
      expect(item.photoUrl).toBe("https://photos.example.org/a.jpg");
      expect(item.photoAlt).toBe("/not/a/link");
      expect((item.contactInfo as Record<string, unknown>).email).toBe(
        "mailto:d3@example-county.gov",
      );
    });
  });
});

describe("DetailCrawlerService detail-plan prompt (#1644)", () => {
  const one = () =>
    createRawResult([
      { externalId: "p-1", detailUrl: "https://example.com/1" },
    ]);

  it("asks prompt-service for the plan prompt and sends the model its text", async () => {
    const extraction = createMockExtraction();
    extraction.fetchWithRetry.mockResolvedValue({
      content:
        "<html><head><script>track()</script><style>p{}</style></head>" +
        "<body><main><p>Full text.</p></main></body></html>",
      fromCache: false,
    });
    const prompts = createMockPromptClient();
    const llm = createMockLlm();

    await newCrawler(extraction, prompts).enrichItems(
      one(),
      createSource(),
      llm,
    );

    const params = prompts.getDetailExtractionPlanPrompt.mock.calls[0][0];
    expect(params.dataType).toBe(DataType.PROPOSITIONS);
    expect(params.contentGoal).toBe("Extract ballot measures with full text");
    // Scripts and styles are input preparation, still done here.
    expect(params.html).toContain("<p>Full text.</p>");
    expect(params.html).not.toContain("track()");
    expect(params.html).not.toContain("p{}");
    expect(llm.generate).toHaveBeenCalledWith(
      `PLAN propositions / Extract ballot measures with full text\n${params.html}`,
      { maxTokens: 512, temperature: 0.1 },
    );
  });

  it("cuts the page at 12 000 characters and says so", async () => {
    const extraction = createMockExtraction();
    extraction.fetchWithRetry.mockResolvedValue({
      content: `<html><body><main><p>${"x".repeat(20000)}</p></main></body></html>`,
      fromCache: false,
    });
    const prompts = createMockPromptClient();

    await newCrawler(extraction, prompts).enrichItems(
      one(),
      createSource(),
      createMockLlm(),
    );

    const { html } = prompts.getDetailExtractionPlanPrompt.mock.calls[0][0];
    expect(html).toHaveLength(12000 + "\n<!-- truncated -->".length);
    expect(html.endsWith("\n<!-- truncated -->")).toBe(true);
  });

  it("records the prompt behind a derived plan on the result", async () => {
    const result = await newCrawler(createMockExtraction()).enrichItems(
      one(),
      createSource(),
      createMockLlm(),
    );

    expect(result.items[0].fullText).toBe(
      "Full bill text here about water policy reform.",
    );
    expect(result.promptHash).toBe(PLAN_PROMPT_HASH);
    expect(result.promptVersion).toBe("v1");
  });

  it("records no prompt when the source declares its fields", async () => {
    const prompts = createMockPromptClient();
    const llm = createMockLlm();

    const result = await newCrawler(
      createMockExtraction(),
      prompts,
    ).enrichItems(
      one(),
      createSource({ detailFields: { fullText: "main p" } }),
      llm,
    );

    expect(prompts.getDetailExtractionPlanPrompt).not.toHaveBeenCalled();
    expect(llm.generate).not.toHaveBeenCalled();
    expect(result.promptHash).toBeUndefined();
    expect(result.promptVersion).toBeUndefined();
  });

  it("records the prompt that was sent when every plan failed", async () => {
    const llm = createMockLlm();
    llm.generate.mockRejectedValue(new Error("model offline"));

    const result = await newCrawler(createMockExtraction()).enrichItems(
      one(),
      createSource(),
      llm,
    );

    expect(result.items[0].fullText).toBeUndefined();
    expect(result.promptHash).toBe(PLAN_PROMPT_HASH);
  });

  it("fails the plan, loudly and without the page, when prompt-service cannot supply it", async () => {
    const prompts = createMockPromptClient();
    prompts.getDetailExtractionPlanPrompt.mockRejectedValue(
      new Error('Prompt template "detail-extraction-plan" not found'),
    );
    const extraction = createMockExtraction();
    const llm = createMockLlm();
    const items = Array.from({ length: 5 }, (_, i) => ({
      externalId: `p-${i}`,
      detailUrl: `https://example.com/${i}`,
    }));

    const result = await newCrawler(extraction, prompts).enrichItems(
      createRawResult(items),
      createSource(),
      llm,
    );

    // No inline fallback: the model is never asked, nothing is stored, and
    // #1642's cap stops the run after three tries.
    expect(llm.generate).not.toHaveBeenCalled();
    expect(prompts.getDetailExtractionPlanPrompt).toHaveBeenCalledTimes(3);
    expect(extraction.fetchWithRetry).toHaveBeenCalledTimes(3);
    expect(result.items.every((i) => i.fullText === undefined)).toBe(true);
    expect(result.warnings[0]).toContain(
      "prompt-service could not supply detail-extraction-plan",
    );
    expect(result.promptHash).toBeUndefined();
  });
});
