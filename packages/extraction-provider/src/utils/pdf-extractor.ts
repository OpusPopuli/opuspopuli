import { Logger } from "@nestjs/common";
import { PDFParse } from "pdf-parse";

/**
 * Structural type for the OCR dependency. Defined here rather than imported
 * from `@opuspopuli/ocr-provider` so this package stays runtime-decoupled
 * from OCR's transitive dep tree (`@nestjs/config`, etc.). Any service that
 * exposes an `extractFromBuffer(buffer, mimeType)` method satisfies the
 * contract — `OcrService` from `@opuspopuli/ocr-provider` does, but this
 * type doesn't require importing it.
 */
export interface IOcrProviderForPdf {
  extractFromBuffer(
    buffer: Buffer,
    mimeType: string,
  ): Promise<{ text: string }>;
  /**
   * What the OCR engine runs with — name, languages, preprocessing — so a
   * recorded parse is reused only by a process OCRing the same way (K-P1).
   * Optional: `OcrService.getProviderInfo` provides it.
   */
  getProviderInfo?(): unknown;
}

/**
 * The version of the extraction cascade below — its tiers, their order, the
 * `looksMeaningful` thresholds and the raster DPI. A parse is reused for
 * unchanged bytes only when it was made under the same key (propositions
 * Phase B, K-P1), so **bump this whenever the cascade's code changes what a
 * PDF parses to**. The rest of the key is read at runtime, not remembered:
 * the installed pdf-parse and mupdf versions and the OCR engine's own
 * description (name, languages, preprocessing, engine version) — see
 * `ExtractionProvider.parserKey`.
 */
export const PDF_EXTRACTOR_VERSION = "pdf-extractor-2";

/**
 * A parse, and whether it is the cascade's full answer. Not complete when a
 * tier the PDF needed could not run — OCR unavailable, or OCR threw — and the
 * text is a best-effort fallback another attempt might improve on. Only a
 * complete parse may be reused.
 */
export interface PdfExtraction {
  text: string;
  complete: boolean;
}

/**
 * Tiered PDF text extractor.
 *
 * Many government PDFs (especially older scanned legislative archives) defeat
 * pure text-extraction libraries. The CA SOS qualified-ballot-measures page
 * for instance links to PDFs where pdf-parse returns only page-marker
 * boilerplate (~80 chars) and mupdf returns ~4 chars (just newlines) — the
 * actual measure body is a scanned image with no text layer.
 *
 * Strategy:
 *   1. **pdf-parse** (fast, ~95% of well-formed PDFs)
 *   2. **mupdf** text extraction (handles malformed/unusual encodings; same
 *      library is reused in tier 3 for rasterization, so adding it as the
 *      tier-2 fallback costs nothing extra)
 *   3. **mupdf rasterization → OCR per page** (image-based PDFs; slow —
 *      ~1-5s per page on Tesseract — and only invoked when the cheaper
 *      tiers fail to produce meaningful text)
 *
 * Each tier is gated by `looksMeaningful`, not just exception-catching:
 * pdf-parse for the SCA 1 case returns successfully with junk, so a pure
 * try/catch fallback would never fire.
 */
export class PdfExtractor {
  private static readonly logger = new Logger(PdfExtractor.name);

  /**
   * Tier-1 → tier-3 cascade. Returns the first meaningful result. If all
   * tiers fail and OCR is unavailable, returns the best-effort tier-2
   * output (which may be empty / junk) — callers should treat short
   * results as "no analyzable content."
   */
  static async extract(
    buffer: Buffer,
    ocrService?: IOcrProviderForPdf,
  ): Promise<string> {
    return (await PdfExtractor.extractWithOutcome(buffer, ocrService)).text;
  }

  /** {@link extract}, saying whether the result is the cascade's full answer. */
  static async extractWithOutcome(
    buffer: Buffer,
    ocrService?: IOcrProviderForPdf,
  ): Promise<PdfExtraction> {
    // Tier 1: pdf-parse
    const t1 = await PdfExtractor.tryPdfParse(buffer);
    if (looksMeaningful(t1)) {
      if (ocrService && textlessPageShare(t1) >= MIXED_SCAN_SHARE) {
        return PdfExtractor.extractMixed(buffer, ocrService, t1);
      }
      return { text: t1, complete: true };
    }
    PdfExtractor.logger.debug(
      `pdf-parse returned ${t1?.length ?? 0} chars (insufficient); trying mupdf text`,
    );

    // Tier 2: mupdf text extraction
    const t2 = await PdfExtractor.tryMupdfText(buffer);
    if (looksMeaningful(t2)) {
      PdfExtractor.logger.debug(
        `mupdf text recovered ${t2.length} chars where pdf-parse failed`,
      );
      return { text: t2, complete: true };
    }
    PdfExtractor.logger.debug(
      `mupdf text returned ${t2?.length ?? 0} chars (insufficient); trying OCR`,
    );

    // Tier 3: mupdf rasterize → OCR
    if (!ocrService) {
      PdfExtractor.logger.warn(
        "PDF needs OCR but no OcrService injected — returning best-effort text",
      );
      return { text: t2 || t1 || "", complete: false };
    }
    const startMs = Date.now();
    try {
      const ocrText = await PdfExtractor.tryMupdfOcr(buffer, ocrService);
      const elapsedSec = ((Date.now() - startMs) / 1000).toFixed(1);
      if (looksMeaningful(ocrText)) {
        PdfExtractor.logger.warn(
          `OCR recovered ${ocrText.length} chars from PDF in ${elapsedSec}s — image-based PDF`,
        );
        return { text: ocrText, complete: true };
      }
      PdfExtractor.logger.warn(
        `OCR returned ${ocrText?.length ?? 0} chars (insufficient) after ${elapsedSec}s`,
      );
      // Not complete: a blank scan and an OCR run that silently came back
      // short look the same from here, and recording the second would pin it
      // until the next version bump. A truly blank PDF is re-OCRed each run —
      // the cost of never pinning a bad read.
      return { text: ocrText || t2 || t1 || "", complete: false };
    } catch (err) {
      PdfExtractor.logger.warn(
        `OCR failed: ${(err as Error).message} — returning best-effort text`,
      );
      return { text: t2 || t1 || "", complete: false };
    }
  }

  /**
   * A PDF whose text layer covers only some pages (#1615): Alameda County's
   * measure packets are scans with a typed submission form, and the form
   * alone made the document "meaningful", so OCR never ran and the measure
   * text was lost. Each page keeps its own text where it has some; only the
   * textless pages are OCRed. Falls back to the tier-1 text, marked
   * incomplete so a later run retries, if OCR throws or reads less.
   */
  private static async extractMixed(
    buffer: Buffer,
    ocrService: IOcrProviderForPdf,
    t1: string,
  ): Promise<PdfExtraction> {
    const startMs = Date.now();
    try {
      const mixed = await PdfExtractor.tryMupdfOcr(buffer, ocrService, true);
      const elapsedSec = ((Date.now() - startMs) / 1000).toFixed(1);
      if (substantiveLength(mixed) > substantiveLength(t1)) {
        PdfExtractor.logger.warn(
          `OCR filled the textless pages of a partly scanned PDF: ${mixed.length} chars in ${elapsedSec}s`,
        );
        return { text: mixed, complete: true };
      }
      PdfExtractor.logger.warn(
        `OCR of a partly scanned PDF added nothing after ${elapsedSec}s — keeping its text layer`,
      );
    } catch (err) {
      PdfExtractor.logger.warn(
        `OCR failed on a partly scanned PDF: ${(err as Error).message} — keeping its text layer`,
      );
    }
    return { text: t1, complete: false };
  }

  private static async tryPdfParse(buffer: Buffer): Promise<string> {
    try {
      const parser = new PDFParse({ data: buffer });
      const result = await parser.getText();
      await parser.destroy();
      return result.text ?? "";
    } catch (err) {
      PdfExtractor.logger.debug(`pdf-parse threw: ${(err as Error).message}`);
      return "";
    }
  }

  private static async tryMupdfText(buffer: Buffer): Promise<string> {
    try {
      const mupdf = await import("mupdf");
      const doc = mupdf.Document.openDocument(buffer, "application/pdf");
      const pageCount = doc.countPages();
      const pages: string[] = [];
      for (let i = 0; i < pageCount; i++) {
        const page = doc.loadPage(i);
        pages.push(page.toStructuredText("preserve-whitespace").asText());
      }
      return pages.join("\n");
    } catch (err) {
      PdfExtractor.logger.debug(
        `mupdf text extraction threw: ${(err as Error).message}`,
      );
      return "";
    }
  }

  /**
   * Rasterize each page to PNG via mupdf, then OCR each PNG via the
   * injected OcrService. Tesseract supports image MIME types only, so the
   * rasterization step is mandatory for image-based PDFs.
   *
   * 200 DPI is the OCR quality / speed sweet spot — higher gives marginal
   * accuracy gains at meaningful runtime cost.
   *
   * With `keepTextLayer`, a page whose own text layer has substance keeps
   * it and is not rasterised (#1615).
   */
  private static async tryMupdfOcr(
    buffer: Buffer,
    ocrService: IOcrProviderForPdf,
    keepTextLayer = false,
  ): Promise<string> {
    const mupdf = await import("mupdf");
    const doc = mupdf.Document.openDocument(buffer, "application/pdf");
    const pageCount = doc.countPages();
    const dpi = 200;
    const matrix = mupdf.Matrix.scale(dpi / 72, dpi / 72);
    const pageTexts: string[] = [];

    for (let i = 0; i < pageCount; i++) {
      const page = doc.loadPage(i);
      if (keepTextLayer) {
        const own = page.toStructuredText("preserve-whitespace").asText();
        if (substantiveLength(own) >= MIN_PAGE_CHARS) {
          pageTexts.push(own);
          continue;
        }
      }
      const pixmap = page.toPixmap(matrix, mupdf.ColorSpace.DeviceRGB);
      const png = pixmap.asPNG();
      const result = await ocrService.extractFromBuffer(
        Buffer.from(png),
        "image/png",
      );
      pageTexts.push(result.text);
    }

    return pageTexts.join("\n");
  }
}

/** pdf-parse's page separator, "-- N of M --". */
const PAGE_MARKER = /--\s*\d+\s*of\s*\d+\s*--/g;

/** Fewer non-whitespace characters than this, and a page has no text layer. */
const MIN_PAGE_CHARS = 50;

/**
 * From this share of textless pages, a PDF that parsed "meaningfully" is
 * treated as partly scanned (#1615). A quarter rather than any: a text PDF
 * with one blank separator page should not pay for OCR.
 */
const MIXED_SCAN_SHARE = 0.25;

function substantiveLength(text: string): number {
  return text.replaceAll(PAGE_MARKER, "").replaceAll(/\s+/g, "").length;
}

/**
 * Share of a pdf-parse result's pages that carry no text layer, read from
 * its "-- N of M --" separators. 0 when the text has no separators, so a
 * parse that cannot be split by page never triggers the per-page path.
 */
export function textlessPageShare(text: string): number {
  const pages = text.split(PAGE_MARKER);
  if (pages.length > 1 && pages.at(-1)!.trim() === "") pages.pop();
  if (pages.length < 2) return 0;
  const textless = pages.filter(
    (p) => substantiveLength(p) < MIN_PAGE_CHARS,
  ).length;
  return textless / pages.length;
}

/**
 * Heuristic for "this looks like real PDF text content, not extraction junk."
 *
 * Real bills are thousands of characters with substantive prose. Junk
 * extractions (page-marker boilerplate, blank pages, unparseable fonts) tend
 * to produce either very short output OR output that's mostly whitespace +
 * page numbers.
 *
 * The threshold is deliberately conservative — we'd rather invoke a slower
 * tier on a borderline case than persist a useless extraction.
 */
export function looksMeaningful(text: string | undefined | null): boolean {
  if (!text) return false;
  if (text.length < 200) return false;
  // Strip "-- N of M --" page markers and any whitespace; require at least
  // 100 chars of substantive content remaining.
  const substantive = text
    .replaceAll(/--\s*\d+\s*of\s*\d+\s*--/g, "")
    .replaceAll(/\s+/g, "");
  return substantive.length >= 100;
}
