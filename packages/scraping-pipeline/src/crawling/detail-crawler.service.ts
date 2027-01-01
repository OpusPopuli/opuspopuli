/**
 * Detail Crawler Service
 *
 * Enriches extracted listing items by fetching their detail pages
 * and extracting rich content (full text, bios, minutes, etc.).
 *
 * Flow:
 * 1. Filter items that have a `detailUrl` field
 * 2. Fetch the first detail page to derive extraction rules (AI, one-time)
 * 3. Apply the same rules to all remaining detail pages (deterministic)
 * 4. Merge extracted content back into the listing items
 *
 * Key behaviors:
 * - Soft failures: if a detail page fetch fails, the listing item is kept as-is
 * - Rate limited: uses ExtractionProvider (already rate-limited + cached)
 * - AI analysis once: all detail pages for a source share the same structure
 */

import { Injectable, Logger } from "@nestjs/common";
import type { ArchiveContext } from "@opuspopuli/extraction-provider";
import * as cheerio from "cheerio";
import type {
  DataSourceConfig,
  RawExtractionResult,
  ILLMProvider,
  SelectorFailure,
  StructuredFieldConfig,
} from "@opuspopuli/common";
import {
  htmlToReadableText,
  mapWithConcurrency,
  networkLaneConcurrency,
} from "@opuspopuli/common";
import { ExtractionProvider } from "@opuspopuli/extraction-provider";
import { PromptClientService } from "../analysis/prompt-client.service.js";
import { extractStructuredArray } from "../extraction/structured-extractor.js";
import { resolveDocumentUrl } from "../extraction/document-url.js";
import { extractAgSummary } from "./ag-summary.js";
import { titleAndSummaryMarkersOf } from "./document-markers.js";
import {
  detailMissFailures,
  newDetailMissTally,
  tallyDetailPage,
  type DetailMissTally,
} from "./detail-miss-tally.js";

/** Maximum detail pages to fetch per source per sync (safety limit against runaway crawling) */
const MAX_DETAIL_PAGES = 500;

/**
 * Pages an AI extraction plan is tried on before the run stops asking
 * (#1642): an LLM outage costs three calls, not one per item.
 */
export const MAX_PLAN_ATTEMPTS = 3;

type ExtractionPlan = Record<string, string | StructuredFieldConfig>;

/**
 * How a run reads its detail pages (#1642). `null` used to mean both "this
 * page is text" and "the AI plan could not be derived", and the caller read
 * both as text — storing an HTML page, markup and all, as the item's bio.
 */
type PlanResolution =
  | { kind: "declared"; plan: ExtractionPlan }
  | { kind: "derived"; plan: ExtractionPlan; prompt: PromptAttestation }
  | { kind: "text" }
  | { kind: "failed"; reason: string; prompt?: PromptAttestation };

/** Which published prompt a model was sent (#1644). */
interface PromptAttestation {
  promptHash: string;
  promptVersion: string;
}

/** A model's plan for a detail page, or why there is none. */
type Derivation =
  | { plan: ExtractionPlan; prompt: PromptAttestation }
  | { reason: string; prompt?: PromptAttestation };

/** A plan a run can reuse: every resolution but a failure. */
type UsablePlan = Exclude<PlanResolution, { kind: "failed" }>;

/** One source's detail crawl, shared by its items. */
interface DetailRun {
  source: DataSourceConfig;
  llm: ILLMProvider;
  warnings: string[];
  failures: Map<string, SelectorFailure>;
  archive?: ArchiveContext;
  /** Resolved once, then reused; null until a page yields one. */
  plan: UsablePlan | null;
  /** AI plans that could not be derived, up to {@link MAX_PLAN_ATTEMPTS}. */
  planFailures: number;
  /** Declared-field misses, for {@link detailMissFailures}. */
  tally: DetailMissTally;
  /**
   * The prompt behind the plan in use, or the last one sent when every
   * derivation failed; absent when no model was asked (#1644).
   */
  prompt?: PromptAttestation;
}

/**
 * A detail page's text and the archived fetch it came from (#1306).
 *
 * Returned together because they are separated immediately afterwards — the
 * text is merged into the item's fields, and only this id still says which
 * bytes it was extracted from.
 */
interface DetailContent {
  content: string;
  /** Absent when archiving was not requested, or the store declined the body */
  sourceVersionId?: string;
}

/** Zero-width space, non-joiner, joiner and word joiner. */
const ZERO_WIDTH_RE = /[\u200B-\u200D\u2060]/g;

/**
 * Readable text for one element, routed through the shared HTML-to-text
 * converter rather than cheerio's `.text()`.
 *
 * `.text()` concatenates descendant text nodes with NO separator, so block
 * boundaries vanish and adjacent words fuse: a Senate page's heading and
 * first paragraph came out as "SenatorJesse", and a surname running into the
 * next sentence as "Grove.The". Measured on 20 scraped Senate bios, 7 carried
 * at least one fused pair.
 *
 * Exported, and free of `this`, so the fusing is directly testable — it was a
 * private method and the regression had no guard, which meant reverting to
 * `.text()` was caught by nothing.
 *
 * Falls back to `.text()` when the element has no inner HTML, the ordinary
 * case for a leaf like `<span>22</span>`.
 *
 * Zero-width characters are removed, not collapsed: JavaScript's `\s` does
 * not match them, and CMS rich-text editors leave them in, often at a line's
 * end. A county contact card's "PatHume@saccounty.gov" carried a trailing
 * U+200B, failed the email schema and took the whole representative with it
 * (#1611). They render as nothing, so dropping them leaves the text a reader
 * sees.
 *
 * @param el - Anything cheerio-shaped enough to yield html and text
 * @returns Whitespace-collapsed readable text
 */
export function elementText(
  el: {
    html(): string | null;
    text(): string;
  },
  options: { paragraphs?: boolean } = {},
): string {
  const inner = el.html();
  if (options.paragraphs && inner) {
    return htmlToReadableText(inner, { paragraphs: true })
      .replaceAll(ZERO_WIDTH_RE, "")
      .trim();
  }
  const text = inner ? htmlToReadableText(inner) : el.text();
  return text.replaceAll(ZERO_WIDTH_RE, "").replaceAll(/\s+/g, " ").trim();
}

/**
 * Fields read with their paragraphs kept (#1617). A biography is prose a
 * reader reads, set in paragraphs on the page; every other field is a value
 * — a name, a phone number, a link — and stays on one line.
 */
const PARAGRAPH_FIELDS = new Set(["bio"]);

@Injectable()
export class DetailCrawlerService {
  private readonly logger = new Logger(DetailCrawlerService.name);

  constructor(
    private readonly extraction: ExtractionProvider,
    private readonly promptClient: PromptClientService,
  ) {}

  /**
   * Enrich extracted items by fetching their detail pages.
   * Items without a `detailUrl` field pass through unchanged.
   *
   * @param rawResult - Raw extraction result from the listing page
   * @param source - Data source configuration (for hints, content goal)
   * @param llm - LLM provider for AI content extraction
   * @returns Enriched raw result with detail page content merged into items
   */
  /**
   * Second enrichment pass: the Attorney General's title-and-summary PDF
   * (opuspopuli#1219).
   *
   * Separate from `enrichItems` because it is a DIFFERENT document with a
   * different job. `detailUrl` is the proponent's submission and feeds
   * `fullText`; `summaryUrl` is the AG's circulating text and feeds `summary`,
   * which is what the corpus embeds and what a petition scan photographs.
   * Conflating them is how `summary` came to hold the title echoed back.
   *
   * Every failure is non-fatal. A missing or unreadable summary leaves the
   * field absent, which is honest — the previous behaviour wrote the title
   * back into it, which looked like data and silently degraded retrieval.
   */
  async enrichSummaries(
    rawResult: RawExtractionResult,
    source: DataSourceConfig,
    archive?: ArchiveContext,
  ): Promise<RawExtractionResult> {
    const items = rawResult.items.filter(
      (item) => typeof item.summaryUrl === "string" && item.summaryUrl,
    );
    if (items.length === 0) return rawResult;

    // How these documents are worded is the region's (#1560). A source that
    // declares no preamble has its summary documents left unfetched, rather
    // than read by another region's wording and parsed to nothing.
    const markers = titleAndSummaryMarkersOf(source.titleAndSummary);
    if (!markers) {
      rawResult.warnings.push(
        `${items.length} title-and-summary document(s) not read: ${source.url} declares no titleAndSummary.preamble`,
      );
      return rawResult;
    }

    this.logger.log(
      `Fetching ${items.length} Attorney General title-and-summary PDF(s)`,
    );

    let written = 0;
    await mapWithConcurrency(
      items.slice(0, MAX_DETAIL_PAGES),
      networkLaneConcurrency(),
      async (item) => {
        const url = DetailCrawlerService.resolveUrl(
          item.summaryUrl as string,
          source.url,
        );
        try {
          // Deliberately drops the archived id: this is the AG title-and-summary
          // PDF, which feeds `summary`, where the detail page feeds `fullText`
          // (#1219). Claims index into `fullText`, so stamping the row with this
          // fetch would point every citation at the wrong document.
          const { text, reason } = extractAgSummary(
            (await this.fetchDetailContent(url, archive)).content,
            markers,
          );
          if (text) {
            item.summary = text;
            written += 1;
          } else {
            rawResult.warnings.push(
              `AG summary rejected for ${String(item.externalId)} (${reason}): ${url}`,
            );
          }
        } catch (error) {
          rawResult.warnings.push(
            `AG summary fetch failed for ${String(item.externalId)}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      },
    );

    this.logger.log(
      `Wrote ${written} of ${items.length} Attorney General summaries`,
    );
    return rawResult;
  }

  async enrichItems(
    rawResult: RawExtractionResult,
    source: DataSourceConfig,
    llm: ILLMProvider,
    archive?: ArchiveContext,
  ): Promise<RawExtractionResult> {
    const itemsWithDetail = rawResult.items.filter(
      (item) => item.detailUrl && typeof item.detailUrl === "string",
    );

    if (
      itemsWithDetail.length === 0 ||
      DetailCrawlerService.readsNothing(source)
    ) {
      return rawResult;
    }

    this.logger.log(
      `Enriching ${itemsWithDetail.length} items with detail page content from ${source.url}`,
    );

    // Limit to prevent excessive fetching
    const toFetch = itemsWithDetail.slice(0, MAX_DETAIL_PAGES);
    if (itemsWithDetail.length > MAX_DETAIL_PAGES) {
      rawResult.warnings.push(
        `Only enriching first ${MAX_DETAIL_PAGES} of ${itemsWithDetail.length} items with detail pages`,
      );
    }

    const run: DetailRun = {
      source,
      llm,
      warnings: rawResult.warnings,
      failures: new Map(),
      archive,
      plan: null,
      planFailures: 0,
      tally: newDetailMissTally(),
    };
    const enrich = (item: Record<string, unknown>) =>
      this.enrichSingleItem(item, run);

    // Resolve the extraction plan from the first detail page that yields one,
    // serially — an LLM-derived plan would otherwise be derived once per
    // concurrent item — then reuse it for the rest, fetched concurrently.
    let settled = 0;
    while (
      settled < toFetch.length &&
      run.plan === null &&
      run.planFailures < MAX_PLAN_ATTEMPTS
    ) {
      await enrich(toFetch[settled++]);
    }
    if (run.plan === null && settled < toFetch.length) {
      rawResult.warnings.push(
        `No extraction plan after ${run.planFailures} attempts; ` +
          `${toFetch.length - settled} remaining detail page(s) not read ` +
          `for ${source.url}`,
      );
    }
    await mapWithConcurrency(
      toFetch.slice(settled),
      networkLaneConcurrency(),
      enrich,
    );

    const failures = [
      ...run.failures.values(),
      ...(run.plan?.kind === "declared"
        ? detailMissFailures(
            run.tally,
            run.plan.plan,
            new Set(run.failures.keys()),
          )
        : []),
    ];
    if (failures.length > 0) {
      rawResult.selectorFailures = [
        ...(rawResult.selectorFailures ?? []),
        ...failures,
      ];
      rawResult.warnings.push(...failures.map((f) => f.message));
    }
    if (run.prompt) {
      rawResult.promptHash = run.prompt.promptHash;
      rawResult.promptVersion = run.prompt.promptVersion;
    }

    return rawResult;
  }

  /**
   * Fetch and extract content from a single detail page, resolving the run's
   * extraction plan if it has none yet.
   */
  private async enrichSingleItem(
    item: Record<string, unknown>,
    run: DetailRun,
  ): Promise<void> {
    const { source, warnings, failures, archive } = run;
    const rawUrl = item.detailUrl as string;
    const detailUrl = DetailCrawlerService.resolveUrl(rawUrl, source.url);

    try {
      await this.enrichFromPrimaryDetail(item, run, detailUrl);
    } catch (error) {
      warnings.push(
        `Detail page fetch failed for ${detailUrl}: ${(error as Error).message}`,
      );
    }

    // Deliberately OUTSIDE the try above: a primary fetch that failed does not
    // imply the secondary will. The base URL may already have come from the
    // listing page, and a biography we can still fetch is worth having.
    await this.enrichFromSecondaryDetail(
      item,
      source,
      warnings,
      failures,
      archive,
    );
  }

  /**
   * Read the item's own detail page with the run's plan. No plan yet: this
   * page resolves one; a page whose AI plan fails stores nothing (#1642).
   * Throws when the fetch fails, which the caller records.
   */
  private async enrichFromPrimaryDetail(
    item: Record<string, unknown>,
    run: DetailRun,
    detailUrl: string,
  ): Promise<void> {
    // The run gave up on an AI plan; its warning already says so.
    if (run.plan === null && run.planFailures >= MAX_PLAN_ATTEMPTS) return;

    const { content: pageContent, sourceVersionId } =
      await this.fetchDetailContent(detailUrl, run.archive);
    // Stamped per item, not per run. `stampProvenance` gives every item in
    // a result the same execution id, which is right for a run — but each
    // item's text came from ITS OWN detail fetch, and a shared reference
    // here would point most rows at some other page's bytes (#1306).
    if (sourceVersionId) item.sourceVersionId = sourceVersionId;
    const isHtml = pageContent.trimStart().startsWith("<");

    if (run.plan === null) {
      const resolved = await this.resolveExtractionPlan(
        pageContent,
        isHtml,
        run.source,
        run.llm,
      );
      // Derived, or a failure after a prompt was sent: either way a model
      // was asked, and the run records which prompt it was.
      if (
        (resolved.kind === "derived" || resolved.kind === "failed") &&
        resolved.prompt
      ) {
        run.prompt = resolved.prompt;
      }
      if (resolved.kind === "failed") {
        // Nothing rather than the page's markup as its bio, and nothing
        // cached: the next item tries again (#1642).
        run.planFailures++;
        run.warnings.push(
          `No extraction plan for ${detailUrl} (${resolved.reason}); ` +
            "its detail content was not read",
        );
        return;
      }
      run.plan = resolved;
    }

    const plan = run.plan.kind === "text" ? {} : run.plan.plan;
    const declared = run.plan.kind === "declared";
    const content = this.extractWithPlan(
      pageContent,
      isHtml,
      plan,
      run.source.dataType,
      run.failures,
      declared,
      detailUrl,
    );
    // A text or PDF page read whole under a declared plan is not a miss of
    // the plan's selectors: there was no markup for them to match.
    if (declared && isHtml) tallyDetailPage(run.tally, plan, content);
    this.mergeContent(item, content);
  }

  /**
   * Fetch one secondary page per item and fill fields the primary left empty
   * (#1383).
   *
   * Exists because the page carrying a representative's biography is not the
   * page carrying their committees: the Assembly roster detail page holds
   * committees, offices and counties, while the biography lives on the
   * member's own caucus site. Repointing `detailUrl` would trade a measured
   * 90% committee recall for an unmeasured bio.
   *
   * Three properties this relies on, all deliberate:
   *
   * - **Absent-only merge.** `mergeContent` already skips keys the item holds,
   *   so a looser secondary selector cannot clobber authoritative primary
   *   data. Reused rather than reimplemented so the two paths cannot drift.
   * - **Isolated failure.** A 404, a timeout, or a selector matching nothing
   *   warns and leaves the item exactly as the primary left it. A bio we could
   *   not fetch must not cost us committees we did.
   * - **Provenance is NOT repointed.** `fetchDetailContent` archives this page
   *   and returns its `sourceVersionId`, which is discarded on purpose:
   *   `item.sourceVersionId` describes the primary page (#1306, stamped per
   *   item), and committees/offices come from there. One id cannot honestly
   *   describe two pages, and claiming the biography came from the roster page
   *   would be worse than claiming nothing. The bytes are archived and
   *   identifiable by URL; per-field provenance is filed separately.
   */
  private async enrichFromSecondaryDetail(
    item: Record<string, unknown>,
    source: DataSourceConfig,
    warnings: string[],
    failures?: Map<string, SelectorFailure>,
    archive?: ArchiveContext,
  ): Promise<void> {
    const config = source.secondaryDetail;
    if (!config) return;

    const base = DetailCrawlerService.readPath(item, config.urlFrom);
    // Absence is normal, not an error: a representative with no website simply
    // has no secondary page. Warning here would fire for every such row and
    // train the operator to ignore the channel.
    if (typeof base !== "string" || base.trim() === "") return;

    // A link read off the primary page is relative to that page, as a
    // browser would resolve it: San Mateo's district pages link their
    // biography as "/district-1/about-jackie-speier".
    const primaryUrl =
      typeof item.detailUrl === "string"
        ? DetailCrawlerService.resolveUrl(item.detailUrl, source.url)
        : source.url;
    const url = DetailCrawlerService.joinUrl(
      DetailCrawlerService.resolveUrl(base.trim(), primaryUrl),
      config.urlSuffix,
    );

    // The politeness budget is the per-host token bucket (S1), which every
    // fetch passes through — a secondary hop to the same site shares its
    // bucket, so it cannot double the rate against it.
    try {
      const { content } = await this.fetchDetailContent(url, archive);
      const isHtml = content.trimStart().startsWith("<");
      if (!isHtml) {
        warnings.push(`Secondary detail page was not HTML: ${url}`);
        return;
      }

      // Selector-only on purpose — NOT extractWithPlan, which falls back to a
      // main-content text dump when the plan matches nothing. For
      // `representatives` the default text field is `bio`, so that fallback
      // would quietly store a page's nav and footer AS the biography and mark
      // it `bioSource: 'scraped'`. That is how #658's "junk bios" happened.
      // Here a selector miss must produce nothing and say so.
      // Empty values count as a miss, not a hit. Demonstrated on
      // `a04.asmdc.org/biography`, where the looser `.field--name-body`
      // selector matches three elements and the FIRST is empty — a
      // keys-only check would see `{ bio: "" }`, warn about nothing, and
      // leave the field silently unset.
      const extracted = Object.fromEntries(
        Object.entries(
          this.extractContent(content, config.fields, failures, url),
        ).filter(
          ([, v]) => v !== undefined && v !== null && String(v).trim() !== "",
        ),
      );
      if (Object.keys(extracted).length === 0) {
        warnings.push(
          `Secondary detail selectors matched nothing on ${url} ` +
            `(${Object.keys(config.fields).join(", ")})`,
        );
        return;
      }

      this.mergeContent(item, extracted);
    } catch (error) {
      warnings.push(
        `Secondary detail fetch failed for ${url}: ${(error as Error).message}`,
      );
    }
  }

  /**
   * A source that declares `detailFields: {}` and no secondary page says its
   * detail pages hold nothing to read. Without this, an item's
   * `contactInfo.website` still becomes its detail page, the empty plan falls
   * through to the main-content text dump, and the page body is stored as the
   * bio. Tried for San Mateo's district pages, which then stored page markup
   * as every supervisor's bio (they now read the bio via `secondaryDetail`).
   */
  private static readsNothing(source: DataSourceConfig): boolean {
    return (
      source.detailFields !== undefined &&
      Object.keys(source.detailFields).length === 0 &&
      !source.secondaryDetail
    );
  }

  /** Read a dot-notated path off an item, e.g. `contactInfo.website`. */
  private static readPath(
    item: Record<string, unknown>,
    path: string,
  ): unknown {
    return path
      .split(".")
      .reduce<unknown>(
        (acc, key) =>
          acc && typeof acc === "object"
            ? (acc as Record<string, unknown>)[key]
            : undefined,
        item,
      );
  }

  /**
   * Join a base URL and an optional path segment with exactly one `/`.
   *
   * Both forms occur in the live data — one rep's stored website lacks the
   * trailing slash every other one has — so this cannot assume either.
   */
  private static joinUrl(base: string, suffix?: string): string {
    if (!suffix) return base;
    return `${base.replace(/\/+$/, "")}/${suffix.replace(/^\/+/, "")}`;
  }

  /**
   * Resolve the extraction plan: config-declared, else text for a page that
   * is not HTML, else AI-derived — or failed, which is not text (#1642).
   */
  private async resolveExtractionPlan(
    pageContent: string,
    isHtml: boolean,
    source: DataSourceConfig,
    llm: ILLMProvider,
  ): Promise<PlanResolution> {
    if (source.detailFields) {
      this.logger.log(
        `Using config-declared detail fields: ${Object.keys(source.detailFields).join(", ")}`,
      );
      return { kind: "declared", plan: source.detailFields };
    }

    if (!isHtml) return { kind: "text" };

    const derived = await this.deriveExtractionPlan(pageContent, source, llm);
    if ("reason" in derived) {
      return { kind: "failed", reason: derived.reason, prompt: derived.prompt };
    }
    const { promptHash, promptVersion } = derived.prompt;
    this.logger.log(
      `AI derived extraction plan with ${Object.keys(derived.plan).length} fields ` +
        `(detail-extraction-plan ${promptVersion} ${promptHash.slice(0, 12)}): ` +
        JSON.stringify(derived.plan),
    );
    return { kind: "derived", plan: derived.plan, prompt: derived.prompt };
  }

  /**
   * Extract content using plan (CSS selectors) or fall back to full-text extraction.
   */
  private extractWithPlan(
    pageContent: string,
    isHtml: boolean,
    plan: Record<string, string | StructuredFieldConfig>,
    dataType: string,
    failures?: Map<string, SelectorFailure>,
    declared = false,
    pageUrl?: string,
  ): Record<string, unknown> {
    if (Object.keys(plan).length > 0 && isHtml) {
      const content = this.extractContent(pageContent, plan, failures, pageUrl);
      if (Object.keys(content).length > 0) {
        this.logger.debug(
          `Extracted fields: ${Object.keys(content).join(", ")}`,
        );
        return content;
      }
      // A plan the region config declared says exactly what to read, so a
      // page without those elements has nothing to give (#1612). The text
      // dump below exists for AI-derived plans, which are guesses; applied
      // here it stored a news feed as a supervisor's biography, and the
      // absent-only merge then kept it over the real one secondaryDetail
      // fetched. The miss is already recorded through `failures`.
      if (declared) return {};
    }

    // Fall back to main content text dump
    if (isHtml) {
      return this.extractMainContentText(pageContent, dataType);
    }
    const fields = this.getDefaultTextFields(dataType);
    return this.extractTextContent(pageContent, fields);
  }

  /**
   * Extract the main text content from an HTML page as a fallback.
   */
  private extractMainContentText(
    html: string,
    dataType: string,
  ): Record<string, string> {
    const $ = cheerio.load(html);
    $("script, style, noscript, svg, iframe, nav, footer, header").remove();
    // Same boundary problem as `elementText` — `.text()` glues a heading to
    // the paragraph after it. The chrome removal above is kept because it
    // operates on the parsed DOM, which is stricter than the regex pass.
    const text =
      elementText($("main").first()) ||
      elementText($("article").first()) ||
      elementText($("body").first());
    const fields = this.getDefaultTextFields(dataType);
    if (text && fields.length > 0) {
      return { [fields[0]]: text };
    }
    return {};
  }

  /**
   * Merge extracted content into an item, supporting dot-notation keys
   * (e.g., "contactInfo.offices" → item.contactInfo.offices).
   * Values can be strings or arrays (for structured field extraction).
   */
  private mergeContent(
    item: Record<string, unknown>,
    content: Record<string, unknown>,
  ): void {
    for (const [key, value] of Object.entries(content)) {
      if (value === undefined || value === null || value === "") continue;

      if (key.includes(".")) {
        const [parent, child] = key.split(".", 2);
        const existing =
          (item[parent] as Record<string, unknown> | undefined) ?? {};
        if (!existing[child]) {
          existing[child] = value;
          item[parent] = existing;
        }
      } else if (!item[key]) {
        item[key] = value;
      }
    }
  }

  /**
   * Default text fields per data type for PDF extraction fallback.
   */
  private getDefaultTextFields(dataType: string): string[] {
    switch (dataType) {
      case "propositions":
        return ["fullText"];
      case "meetings":
        return ["minutes"];
      case "representatives":
        return ["bio"];
      default:
        return ["fullText"];
    }
  }

  /**
   * Fetch detail page content, handling PDF extraction if needed.
   *
   * URLs ending in .pdf are fetched binary-safe via fetchPdfText; the
   * old pattern of `fetchWithRetry → Buffer.from(content, "binary")`
   * silently mangled real PDF bytes (the response.text() UTF-8 decode
   * is irreversible for non-ASCII bytes, leaving the parser to fail
   * with "Invalid Root reference"). For pages that don't end in .pdf
   * but turn out to be PDF responses, we re-fetch as bytes since the
   * first fetch's content is already corrupted.
   */
  private async fetchDetailContent(
    detailUrl: string,
    archive?: ArchiveContext,
  ): Promise<DetailContent> {
    // Detail pages and their PDFs are the artifacts claims actually cite —
    // `fullText` comes from here — so these are the fetches worth archiving
    // (#1276). List and discovery pages deliberately are not.
    const options = archive ? { archive } : {};

    if (detailUrl.toLowerCase().endsWith(".pdf")) {
      const pdf = await this.extraction.fetchPdfText(detailUrl, options);
      this.logger.debug(
        `Extracted ${pdf.text.length} chars from PDF: ${detailUrl}`,
      );
      return { content: pdf.text, sourceVersionId: pdf.sourceVersionId };
    }

    const fetchResult = await this.extraction.fetchWithRetry(
      detailUrl,
      options,
    );
    if (fetchResult.content.startsWith("%PDF")) {
      // URL didn't advertise .pdf but the response body is one — refetch
      // as bytes. The text-mode body is already corrupted; we can't
      // recover it via Buffer.from(content, "binary").
      const pdf = await this.extraction.fetchPdfText(detailUrl, options);
      this.logger.debug(
        `Extracted ${pdf.text.length} chars from PDF: ${detailUrl} (content-sniffed)`,
      );
      // The archived artifact is the one from the REFETCH, not the mangled
      // first read — that is the byte sequence this text was extracted from.
      return { content: pdf.text, sourceVersionId: pdf.sourceVersionId };
    }

    return {
      content: fetchResult.content,
      sourceVersionId: fetchResult.sourceVersionId,
    };
  }

  /**
   * Ask a model for a CSS-selector plan over one detail page, keyed by domain
   * field name. The prompt is prompt-service's `detail-extraction-plan`
   * (#1644); only the page's HTML is prepared here. A prompt-service that
   * cannot supply it fails the derivation, as a bad answer does (#1642):
   * there is no inline fallback.
   */
  private async deriveExtractionPlan(
    html: string,
    source: DataSourceConfig,
    llm: ILLMProvider,
  ): Promise<Derivation> {
    let promptText: string;
    let prompt: PromptAttestation;
    try {
      const response = await this.promptClient.getDetailExtractionPlanPrompt({
        dataType: source.dataType,
        contentGoal: source.contentGoal,
        html: DetailCrawlerService.pageForPlan(html),
      });
      promptText = response.promptText;
      prompt = {
        promptHash: response.promptHash,
        promptVersion: response.promptVersion,
      };
    } catch (error) {
      return this.derivationFailed(
        `prompt-service could not supply detail-extraction-plan: ${(error as Error).message}`,
      );
    }

    try {
      const result = await llm.generate(promptText, {
        maxTokens: 512,
        temperature: 0.1,
      });
      const plan = DetailCrawlerService.parsePlan(result.text);
      return plan
        ? { plan, prompt }
        : {
            reason: "the model's answer was not a field-to-selector map",
            prompt,
          };
    } catch (error) {
      return this.derivationFailed((error as Error).message, prompt);
    }
  }

  private derivationFailed(
    reason: string,
    prompt?: PromptAttestation,
  ): Derivation {
    this.logger.warn(
      `Failed to derive extraction plan from detail page: ${reason}`,
    );
    return { reason, prompt };
  }

  /**
   * The page as the model reads it: scripts, styles and embeds removed, cut
   * at 12 000 characters with a marker saying so.
   */
  private static pageForPlan(html: string): string {
    const $ = cheerio.load(html);
    $("script, style, noscript, svg, iframe").remove();
    const simplified = $.html() ?? "";
    return simplified.length > 12000
      ? simplified.slice(0, 12000) + "\n<!-- truncated -->"
      : simplified;
  }

  /**
   * A model's answer as a field-to-selector map, or null. Tolerates a fenced
   * code block; throws on JSON that does not parse, which the caller treats as
   * a failed derivation.
   */
  private static parsePlan(answer: string): ExtractionPlan | null {
    let json = answer.trim();
    if (json.startsWith("```")) {
      json = json.replace(/^```(?:json)?\n?/, "").replace(/\n?```$/, "");
    }
    const plan = JSON.parse(json) as unknown;
    return typeof plan === "object" &&
      plan !== null &&
      Object.values(plan).every((v) => typeof v === "string")
      ? (plan as Record<string, string>)
      : null;
  }

  /**
   * Extract structured content from a detail page using CSS selectors.
   * Supports both simple string selectors and StructuredFieldConfig for arrays.
   */
  private extractContent(
    html: string,
    plan: Record<string, string | StructuredFieldConfig>,
    failures?: Map<string, SelectorFailure>,
    /** The page `html` came from, so a relative link it carries resolves (#1632). */
    pageUrl?: string,
  ): Record<string, unknown> {
    const $ = cheerio.load(html);
    $("script, style, noscript, svg, iframe").remove();

    const result: Record<string, unknown> = {};

    for (const [field, config] of Object.entries(plan)) {
      try {
        if (typeof config === "object" && config.selector) {
          // Structured array extraction
          result[field] = this.extractStructuredField($, config);
        } else if (typeof config === "string") {
          const value = this.extractSimpleField($, field, config, pageUrl);
          if (value) result[field] = value;
        }
      } catch (error) {
        // Invalid selector (e.g. Cheerio parse failure). Previously a bare
        // catch {} — detailFields drift produced no diagnostic at all
        // (#966 W1). Keyed by field so the same broken selector isn't
        // recorded once per enriched item.
        const selector =
          typeof config === "string" ? config : (config.selector ?? "");
        failures?.set(field, {
          kind: "detail_field_error",
          field,
          selector,
          message:
            'Detail field "' +
            field +
            '" selector failed: "' +
            selector +
            '" — ' +
            (error as Error).message,
        });
      }
    }

    return result;
  }

  /**
   * Extract a single text or attribute value from a CSS selector.
   */
  /**
   * Text of an element, with whitespace at tag boundaries (#1382 follow-up).
   *
   * cheerio's `.text()` concatenates descendant text nodes with NOTHING
   * between them, so a heading followed by a paragraph comes back as
   * "SenatorJesse Arreguin" and a sentence boundary as "Elk Grove.The only
   * woman". Measured on the first scraped Senate bios: 7 of 20 carried glued
   * words. That corrupts sentence splitting, claim matching and embeddings
   * silently — nothing downstream can tell "Grove.The" from a typo on the
   * page.
   *
   * Routed through `htmlToReadableText` rather than a local fix, for three
   * reasons: it already inserts separators at tag boundaries, it already
   * strips nested script/style/nav/header/footer chrome, and it is the SAME
   * function the text-dump fallback and the eval harness use — so selector
   * extraction and full-text extraction can no longer disagree about what the
   * page says.
   *
   * Falls back to `.text()` when the element has no inner HTML, which is the
   * ordinary case for a leaf like `<span>22</span>`.
   */
  private extractSimpleField(
    $: cheerio.CheerioAPI,
    field: string,
    rawSelector: string,
    pageUrl?: string,
  ): string | undefined {
    const [selector, attrSpec] = rawSelector.split("|attr:");
    const el = $(selector);
    if (el.length === 0) return undefined;

    // A link is stored absolute, resolved as the page means it (#1632): these
    // fields have no url_resolve transform, so a site-relative portrait was
    // stored relative and resolved against our own site.
    if (attrSpec) {
      const value = el.first().attr(attrSpec);
      return value === undefined
        ? undefined
        : resolveDocumentUrl(value, attrSpec, $, pageUrl);
    }
    if (field.includes("website") || field.includes("url")) {
      const href = el.first().attr("href");
      return href === undefined
        ? elementText(el.first())
        : resolveDocumentUrl(href, "href", $, pageUrl);
    }
    return (
      elementText(el.first(), { paragraphs: PARAGRAPH_FIELDS.has(field) }) ||
      undefined
    );
  }

  /**
   * Extract an array of structured objects from repeating HTML sections.
   * Delegates to the shared extractStructuredArray utility, using the document
   * root as the scope (detail pages are extracted whole-document).
   */
  private extractStructuredField(
    $: cheerio.CheerioAPI,
    config: StructuredFieldConfig,
  ): Record<string, string>[] {
    return extractStructuredArray(
      $,
      $.root(),
      config.selector,
      config.children,
    );
  }

  /**
   * Extract content from plain text (PDF).
   * Assigns the full text to the first requested field.
   */
  private extractTextContent(
    text: string,
    fields: string[],
  ): Record<string, string> {
    const cleaned = text.replaceAll(/\s+/g, " ").trim();
    const result: Record<string, string> = {};
    if (cleaned && fields.length > 0) {
      result[fields[0]] = cleaned;
    }
    return result;
  }

  /**
   * Resolve a relative URL against the source's base URL.
   * If the URL is already absolute, returns it unchanged.
   */
  static resolveUrl(url: string, baseUrl: string): string {
    if (url.startsWith("http://") || url.startsWith("https://")) {
      return url;
    }
    try {
      return new URL(url, baseUrl).href;
    } catch {
      return url;
    }
  }
}
