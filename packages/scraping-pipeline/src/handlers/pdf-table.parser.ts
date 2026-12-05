import type { SheetGrid } from "./xlsx-sheet.parser.js";

/**
 * A PDF table as a grid of cell strings, the way `parseXlsxGrid` gives a
 * sheet (#1489). For a publisher whose certified figures exist only as a PDF
 * table, such as a Statement of Vote's participation statistics.
 *
 * Cells are placed by position, not by the order of the text. A PDF's text
 * layer omits an empty cell outright: read in order, every cell after it
 * slides one column left, and an all-mail county's turnout would be read
 * from the column beside it. So:
 *
 * - a row is the text items that share a baseline;
 * - the columns are the right edges the numbers of numeric rows share
 *   (figures are right-aligned, so each column's numbers line up);
 * - each number goes under the column it lines up with, and a column with
 *   nothing on that row stays "";
 * - a numeric row's label is the text before its first number, joined with
 *   spaces, footnote markers included ("Alameda *"): `labelCleanup` in the
 *   sheet layout strips those.
 *
 * Rows that aren't numeric (titles, wrapped headers, footnotes) come back as
 * their text items in order, which a handler matching labels skips. A number
 * that lines up with no column fails the parse rather than being placed
 * beside it.
 *
 * Deliberately dumb, like the xlsx reader: no AI and no guessing at what a
 * column means. The handler reads columns by index and reconciles the table
 * against its own total, which is what proves the columns are the ones it
 * expects.
 */

/** A text item: its string and where its edges and baseline sit. */
export interface TextItem {
  str: string;
  left: number;
  right: number;
  y: number;
}

/** Items within this many points vertically share a line. */
const LINE_TOLERANCE = 2;
/** Right edges within this many points belong to one column. */
const COLUMN_TOLERANCE = 4;

const NUMBER = /^-?[\d,]+(?:\.\d+)?%?$/;

export async function parsePdfGrid(buffer: Buffer): Promise<SheetGrid> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buffer),
    isEvalSupported: false,
    useSystemFonts: false,
    // Text is all that's read: no fonts are drawn, so no font data is needed.
    verbosity: 0,
  }).promise;
  try {
    const grid: SheetGrid = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const items: TextItem[] = [];
      for (const item of content.items) {
        if (!("str" in item) || item.str.trim() === "") continue;
        const left = item.transform[4];
        items.push({
          str: item.str.trim(),
          left,
          right: left + item.width,
          y: item.transform[5],
        });
      }
      grid.push(...pageGrid(items));
    }
    return grid;
  } finally {
    await doc.destroy();
  }
}

/** One page's lines, top to bottom, each item ordered left to right. */
function linesOf(items: TextItem[]): TextItem[][] {
  const lines: TextItem[][] = [];
  for (const item of [...items].sort((a, b) => b.y - a.y || a.left - b.left)) {
    const line = lines.find((l) => Math.abs(l[0].y - item.y) <= LINE_TOLERANCE);
    if (line) line.push(item);
    else lines.push([item]);
  }
  return lines.map((l) => l.sort((a, b) => a.left - b.left));
}

/** Where a line's figures start: after the text that labels it. */
const figuresFrom = (line: TextItem[]) =>
  line.findIndex((i) => NUMBER.test(i.str));

/**
 * A line is numeric when it has a label and everything from its first
 * number on is a number.
 */
const isNumeric = (line: TextItem[]) => {
  const from = figuresFrom(line);
  return from > 0 && line.slice(from).every((i) => NUMBER.test(i.str));
};

/**
 * The columns: right edges the numbers of most numeric lines share.
 *
 * A column must line up on at least half the numeric lines (and two): a
 * stray number would otherwise become a column of its own and shift every
 * row's column indexes, so a handler reading column 8 would quietly read its
 * neighbour. Unshared, it lines up with no column and fails the parse.
 */
function columnsOf(lines: TextItem[][]): number[] {
  const numeric = lines.filter(isNumeric);
  const edges = numeric
    .flatMap((l) => l.slice(figuresFrom(l)).map((i) => i.right))
    .sort((a, b) => a - b);
  const clusters: { edge: number; count: number }[] = [];
  for (const edge of edges) {
    const last = clusters.at(-1);
    if (last && edge - last.edge <= COLUMN_TOLERANCE) last.count++;
    else clusters.push({ edge, count: 1 });
  }
  const shared = Math.max(2, Math.ceil(numeric.length / 2));
  return clusters.filter((c) => c.count >= shared).map((c) => c.edge);
}

/** One page's text items as grid rows. Exported for tests. */
export function pageGrid(items: TextItem[]): SheetGrid {
  const lines = linesOf(items);
  const columns = columnsOf(lines);
  return lines.map((line) => {
    if (!isNumeric(line)) return line.map((i) => i.str);
    const from = figuresFrom(line);
    const label = line
      .slice(0, from)
      .map((i) => i.str)
      .join(" ");
    const row = [label, ...columns.map(() => "")];
    for (const item of line.slice(from)) {
      const at = columns.findIndex(
        (c) => Math.abs(c - item.right) <= COLUMN_TOLERANCE,
      );
      if (at < 0) {
        throw new Error(
          `PDF table: "${item.str}" on the "${label}" row lines up with no column`,
        );
      }
      row[at + 1] = item.str;
    }
    return row;
  });
}
