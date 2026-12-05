/**
 * Placing a PDF table's text by position (#1489): synthetic items, laid out
 * as a participation table is, with right-aligned figures.
 */
import { pageGrid, type TextItem } from "../src/handlers/pdf-table.parser";

/** An item whose right edge sits at `right`, on baseline `y`. */
const at = (str: string, right: number, y: number): TextItem => ({
  str,
  left: right - str.length * 5,
  right,
  y,
});
/** A label, left-aligned at x 40. */
const label = (str: string, y: number): TextItem => ({
  str,
  left: 40,
  right: 40 + str.length * 5,
  y,
});
// Columns' right edges: registered, precinct, mail, total, turnout.
const COLUMNS = [200, 260, 320, 380, 440];
const row = (
  y: number,
  name: string,
  cells: (string | null)[],
  marker?: string,
) => [
  label(name, y),
  ...(marker ? [at(marker, 40 + name.length * 5 + 6, y)] : []),
  ...cells.flatMap((cell, i) =>
    cell === null ? [] : [at(cell, COLUMNS[i], y)],
  ),
];

describe("pageGrid", () => {
  const items = [
    label("VOTER PARTICIPATION BY COUNTY", 700),
    label("County", 680),
    at("Registered", 200, 680),
    at("Turnout", 440, 680),
    ...row(660, "Alder", ["1,000", "100", "400", "500", "50.00%"], "*"),
    // All-mail: the precinct cell is blank, and the text layer has no item.
    ...row(645, "Birch", ["2,000", null, "900", "900", "45.00%"], "**"),
    ...row(630, "State Total", ["3,000", "100", "1,300", "1,400", null]),
    label("*Voter's Choice Act county", 600),
  ];

  it("places each figure under its column, leaving a blank cell blank", () => {
    const grid = pageGrid(items);
    expect(grid).toContainEqual([
      "Alder *",
      "1,000",
      "100",
      "400",
      "500",
      "50.00%",
    ]);
    expect(grid).toContainEqual([
      "Birch **",
      "2,000",
      "",
      "900",
      "900",
      "45.00%",
    ]);
    expect(grid).toContainEqual([
      "State Total",
      "3,000",
      "100",
      "1,300",
      "1,400",
      "",
    ]);
  });

  it("returns titles, headers and notes as their text, in order", () => {
    const grid = pageGrid(items);
    expect(grid[0]).toEqual(["VOTER PARTICIPATION BY COUNTY"]);
    expect(grid[1]).toEqual(["County", "Registered", "Turnout"]);
    expect(grid.at(-1)).toEqual(["*Voter's Choice Act county"]);
  });

  it("refuses a figure that lines up with no column", () => {
    const stray = [
      ...items,
      ...row(615, "Cedar", ["3,000"]),
      at("77", 290, 615),
    ];
    expect(() => pageGrid(stray)).toThrow(
      '"77" on the "Cedar" row lines up with no column',
    );
  });
});
