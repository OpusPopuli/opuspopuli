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

/** A figure: digits with thousands commas or none, a decimal, a percent. */
const NUMBER = /^-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$/;

/**
 * Read a PDF table. `columns`, when given, is the number of figure columns
 * the table must have: a page whose layout yields any other number fails,
 * rather than every index after a missing column sliding left.
 */
export async function parsePdfGrid(
  buffer: Buffer,
  { columns }: { columns?: number } = {},
): Promise<SheetGrid> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buffer),
    // No font program runs: text is all that's read, and none is drawn.
    isEvalSupported: false,
    useSystemFonts: false,
    verbosity: 0,
  }).promise;
  try {
    const pages: TextItem[][] = [];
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
      pages.push(items);
    }
    return tableGrid(pages, columns);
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
 * figure on is a figure.
 *
 * A line with a label and two or more figures that is not wholly numeric
 * ("1,234 —", "N/A") is a table row this reader can't place: returned in
 * text order it would shift every cell after the stranger, which is the
 * misread placing by position exists to prevent. So it fails.
 */
function isNumeric(line: TextItem[]): boolean {
  const from = figuresFrom(line);
  if (from <= 0) return false;
  const rest = line.slice(from);
  if (rest.every((i) => NUMBER.test(i.str))) return true;
  if (rest.filter((i) => NUMBER.test(i.str)).length >= 2) {
    const label = line
      .slice(0, from)
      .map((i) => i.str)
      .join(" ");
    const odd = rest.find((i) => !NUMBER.test(i.str))?.str;
    throw new Error(
      `PDF table: the "${label}" row mixes figures with "${odd}", which can't be placed by column`,
    );
  }
  return false;
}

/**
 * The columns: right edges the figures of most numeric lines share, across
 * every page of the table.
 *
 * A column must line up on at least half the numeric lines (and two): a
 * stray figure would otherwise become a column of its own and shift every
 * row's column indexes, so a handler reading column 8 would quietly read its
 * neighbour. Unshared, it lines up with no column and fails the parse. Edges
 * join a cluster by their distance from its last edge, so a column whose
 * figures vary a little in width stays one column.
 */
function columnsOf(lines: TextItem[][]): number[] {
  const numeric = lines.filter(isNumeric);
  const edges = numeric
    .flatMap((l) => l.slice(figuresFrom(l)).map((i) => i.right))
    .sort((a, b) => a - b);
  const clusters: { edges: number[] }[] = [];
  for (const edge of edges) {
    const last = clusters.at(-1);
    if (last && edge - (last.edges.at(-1) as number) <= COLUMN_TOLERANCE) {
      last.edges.push(edge);
    } else {
      clusters.push({ edges: [edge] });
    }
  }
  const shared = Math.max(2, Math.ceil(numeric.length / 2));
  return clusters
    .filter((c) => c.edges.length >= shared)
    .map((c) => c.edges.reduce((a, b) => a + b, 0) / c.edges.length);
}

/** The nearest column to a figure's right edge, within tolerance, or -1. */
function columnOf(columns: number[], right: number): number {
  let best = -1;
  for (const [i, c] of columns.entries()) {
    const d = Math.abs(c - right);
    if (
      d <= COLUMN_TOLERANCE &&
      (best < 0 || d < Math.abs(columns[best] - right))
    ) {
      best = i;
    }
  }
  return best;
}

/** One numeric line as a row: its label, then a cell per column. */
function rowOf(line: TextItem[], columns: number[]): string[] {
  const from = figuresFrom(line);
  const label = line
    .slice(0, from)
    .map((i) => i.str)
    .join(" ");
  const row = [label, ...columns.map(() => "")];
  for (const item of line.slice(from)) {
    const at = columnOf(columns, item.right);
    if (at < 0) {
      throw new Error(
        `PDF table: "${item.str}" on the "${label}" row lines up with no column`,
      );
    }
    if (row[at + 1] !== "") {
      // A footnote digit or stray glyph ending on a figure's edge would
      // otherwise replace it without a word.
      throw new Error(
        `PDF table: "${item.str}" and "${row[at + 1]}" on the "${label}" row both line up with one column`,
      );
    }
    row[at + 1] = item.str;
  }
  return row;
}

/**
 * A table's pages as grid rows, its columns found across all of them.
 * Exported for tests: `parsePdfGrid` supplies the text items.
 */
export function tableGrid(pages: TextItem[][], expected?: number): SheetGrid {
  const lines = pages.flatMap(linesOf);
  const columns = columnsOf(lines);
  if (expected !== undefined && columns.length !== expected) {
    throw new Error(
      `PDF table: found ${columns.length} figure columns, not the ${expected} the layout expects`,
    );
  }
  return lines.map((line) =>
    isNumeric(line) ? rowOf(line, columns) : line.map((i) => i.str),
  );
}

/** One page's text items as grid rows. Exported for tests. */
export function pageGrid(items: TextItem[]): SheetGrid {
  return tableGrid([items]);
}
