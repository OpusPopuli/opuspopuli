/**
 * Strip HTML to the readable text an LLM prompt is built from.
 *
 * ## Why this is shared rather than private
 *
 * This existed TWICE, byte for byte: as a private method on
 * `RegionSyncService` and again on `HttpFetcherService` (which is registered in
 * `region.module.ts` and injected nowhere). Two copies of the function that
 * decides what the model sees is a divergence waiting to happen — improve the
 * stripping in one and every path using the other silently keeps the old
 * behaviour, with no test able to notice.
 *
 * It also has to be importable from a package, because the eval harness needs
 * the SAME implementation production uses. A harness that strips HTML its own
 * way measures a prompt production never sends, which is the trap
 * `eval-harness/src/backends/llm.ts` already warns about: "a harness configured
 * differently from production measures a system nobody runs."
 *
 * ## What it does and does not do
 *
 * Regex stripping, not parsing. Removes script/style/nav/header/footer
 * wholesale, drops remaining tags, decodes the handful of entities that appear
 * in civic pages, and collapses whitespace. `<aside>` is deliberately kept —
 * see the comment at that line (#1382).
 *
 * It is deliberately not a DOM parser. The known cost is that content which
 * only exists inside those stripped containers is lost — and content in
 * `<table>` markup survives only as its cell text, with the row and column
 * relationships gone. That matters for the ballot-measure status pages, whose
 * facts are tabular; whether it is why they extract to nothing is measurable
 * with this function and a gold set, not by argument.
 */

/** Numeric entity ceiling — above this, `String.fromCharCode` is meaningless. */
const MAX_ENTITY_CODE = 0x10ffff;

/**
 * Named entities, which the original handled for exactly six cases and let
 * everything else through as literal text.
 *
 * Measured 2026-09-26 across the six California civics pages: four named
 * entities survive extraction and reach the prompt — `&rsquo;` (16
 * occurrences), `&ldquo;` (12), `&rdquo;` (12), `&mdash;` (2). So a page about
 * the "State&rsquo;s Rainy Day Fund" was handing the model that literal string.
 *
 * Small noise, but the same family as the NUL byte guarded below: bytes that are
 * not what the page says, inside a prompt, for no reason. The four measured
 * cases plus their obvious neighbours — and `&sect;`, because legal text is full
 * of section marks.
 *
 * Anything not listed stays LITERAL rather than being stripped or guessed, so an
 * unhandled entity shows up in output as itself and can be added here.
 */
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  sect: "§",
  para: "¶",
  bull: "•",
  middot: "·",
  deg: "°",
  copy: "©",
  reg: "®",
  trade: "™",
  laquo: "«",
  raquo: "»",
  apos: "'",
  times: "×",
  frac12: "½",
  frac14: "¼",
  frac34: "¾",
};

/**
 * Tags whose edges are paragraph edges, for {@link HtmlToTextOptions.paragraphs}.
 * Inline tags (`a`, `span`, `strong`, …) are not, so a link inside a sentence
 * stays inside it.
 */
const BLOCK_EDGE_RE =
  /<\/?(?:p|div|li|ul|ol|h[1-6]|section|article|blockquote|table|tr|dl|dt|dd|figure|figcaption|aside|main)\b[^>]*>|<br\s*\/?>/gi;

/** Marks a paragraph edge until whitespace is collapsed. */
const PARAGRAPH_MARK = "\u2029";

/**
 * A list item's opening tag, for {@link HtmlToTextOptions.paragraphs}, with
 * any block tags that open with it: in `<li><p>Chair</p></li>` the `<p>` is
 * the item's own text, not a paragraph after an empty item.
 */
const LIST_ITEM_RE =
  /<li\b[^>]*>(?:\s*<(?:p|div|h[1-6]|section|article|blockquote|figure|aside)\b[^>]*>)*/gi;

/**
 * Opens each list item's paragraph, so a list stays a list: without it,
 * "Lynda brings:" is followed by eight short lines that read as headings.
 */
export const LIST_ITEM_MARK = "\u2022 ";

export interface HtmlToTextOptions {
  /**
   * Keep the page's paragraphs as blank-line breaks (#1617). Off by default:
   * prompts and most fields want one line. A biography read as one line is
   * a wall of text — the Assembly's run to 6,000 characters — while the page
   * set it in paragraphs a reader can follow.
   */
  paragraphs?: boolean;
}

export function htmlToReadableText(
  html: string,
  options: HtmlToTextOptions = {},
): string {
  let s = html;
  s = s.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
  s = s.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
  s = s.replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, "");
  s = s.replace(/<header\b[^>]*>[\s\S]*?<\/header>/gi, "");
  s = s.replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/gi, "");
  // `<aside>` is deliberately NOT stripped (#1382).
  //
  // It was, on the reasonable assumption that an aside is sidebar chrome. The
  // California Senate caucus template puts the member's BIOGRAPHY in one:
  // `<aside class="container-fluid clearfix" role="complementary">` wraps the
  // page's actual content. Stripping it removed 11,181 characters from
  // sd08.senate.ca.gov and reduced a 43 KB page to 96 characters — the
  // `<title>` and a skip link — while the biography sat in the fetched bytes
  // the whole time. That is what #1381 published invented bios against.
  //
  // Measured across all 120 archived representative pages before changing it,
  // because "asides are chrome" is true often enough to be worth checking:
  //
  //   | group     | pages | avg text now | avg if kept |
  //   |-----------|------:|-------------:|------------:|
  //   | assembly  |    80 |        1,203 |       1,203 |
  //   | sr*.senate|    10 |        1,121 |       1,121 |
  //   | sd*.senate|    30 |          321 |       2,041 |
  //
  // Byte-identical on 90 of 120 pages — they carry no `<aside>` at all — and
  // 23 of the 25 dead `sd*` pages come back. So the feared cost does not occur
  // in this corpus, and the gain is the only pages that contain a biography.
  //
  // A size heuristic ("strip it if it looks small enough to be chrome") was
  // considered and rejected: it guesses at pages nobody has seen yet, and
  // `isLikelyValidBio` + `bioNoisePatterns` already exist downstream to reject
  // junk that does get through. Preferring `<main>` was also rejected — sd08
  // HAS a `<main>`, it holds 501 characters, and the biography is not in it.
  s = s.replace(/<!--[\s\S]*?-->/g, "");
  if (options.paragraphs) {
    s = s.replace(LIST_ITEM_RE, PARAGRAPH_MARK + LIST_ITEM_MARK);
    s = s.replace(BLOCK_EDGE_RE, PARAGRAPH_MARK);
  }
  s = s.replace(/<[^>]+>/g, " ");
  s = s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (whole, n: string) => {
      // Guarded, unlike the original: String.fromCharCode(NaN) yields "\u0000",
      // and a stray NUL inside a prompt is the kind of byte that makes a model's
      // JSON unparseable for reasons nobody can see in a log.
      const code = Number(n);
      return Number.isInteger(code) && code > 0 && code <= MAX_ENTITY_CODE
        ? String.fromCodePoint(code)
        : whole;
    })
    // Named entities last, so the explicit cases above keep priority. Unknown
    // names are returned unchanged — visible, not guessed.
    .replace(
      /&([a-zA-Z][a-zA-Z0-9]{1,10});/g,
      (whole, name: string) => NAMED_ENTITIES[name] ?? whole,
    );
  if (options.paragraphs) return toParagraphs(s);
  s = s
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
  return s;
}

/**
 * Collapse whitespace within each paragraph, and each run of paragraph
 * edges — nested blocks close several at once — to one blank line. The
 * HTML's own line breaks are source formatting, not paragraphs, so they
 * collapse like any other space. `\s` matches the mark itself, hence the
 * negated class for the first pass.
 */
function toParagraphs(s: string): string {
  return s
    .replace(/[^\S\u2029]+/g, " ")
    .split(PARAGRAPH_MARK)
    .map(tidyParagraph)
    .filter((p) => p !== "" && p !== LIST_ITEM_MARK.trim())
    .join("\n\n");
}

/**
 * Trim a paragraph, and drop the space a closing inline tag leaves before
 * punctuation: `<a>Farm Trails</a>, she` reads "Farm Trails , she".
 */
function tidyParagraph(p: string): string {
  return p.replace(/ ([,.;:!?])(?=\s|$)/g, "$1").trim();
}
