import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { CountyShape } from "@/components/map/CountyShape";
import type { CountyShapes, MapShape } from "@/lib/shapes";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

const shape = (
  id: string,
  overrides: Partial<MapShape> = {},
  url = "https://example.gov/districts",
): MapShape => ({
  jurisdictionId: id,
  fipsCode: null,
  name: id,
  type: "COUNTY_SUPERVISOR_DISTRICT",
  path: `M0 0 ${id.length} 0 1 1Z`,
  insetPath: null,
  source: { name: `src ${url}`, url, retrievedAt: "2026-11-27T00:00:00Z" },
  ...overrides,
});

function county(overrides: Partial<CountyShapes> = {}): CountyShapes {
  return {
    fips: "99001",
    viewBox: [0, 0, 1000, 800],
    outline: shape(
      "county",
      { type: "COUNTY" },
      "https://example.gov/counties",
    ),
    districts: [shape("d1"), shape("d2")],
    inset: null,
    fit: { gapShare: 0.001, overlapShare: 0, bestEffort: false },
    ...overrides,
  };
}

const tones = (svg: Element) =>
  [...svg.querySelectorAll("path")].map((p) => p.dataset.tone);

describe("CountyShape (#1498)", () => {
  it("draws the outline under its districts, hidden from assistive tech", () => {
    render(<CountyShape shapes={county()} />);
    const [svg] = screen.getAllByTestId("shapes");

    expect(svg).toHaveAttribute("viewBox", "0 0 1000 800");
    expect(svg.closest("[aria-hidden='true']")).not.toBeNull();
    expect(tones(svg)).toEqual(["land", "district", "district"]);
  });

  it("fills only the reader's own district", () => {
    render(<CountyShape shapes={county()} highlightId="d2" />);
    expect(tones(screen.getByTestId("shapes"))).toEqual([
      "land",
      "district",
      "highlight",
    ]);
  });

  it("draws outlying parts in an inset, in its own frame", () => {
    const shapes = county({
      outline: shape("county", { insetPath: "M0 0 9 0 9 9Z" }),
      districts: [shape("d1", { path: "", insetPath: "M1 1 2 1 2 2Z" })],
      inset: { viewBox: [0, 0, 1000, 600] },
    });
    render(<CountyShape shapes={shapes} />);

    const [main, inset] = screen.getAllByTestId("shapes");
    // A district wholly offshore has no main path, so it isn't drawn there.
    expect(tones(main)).toEqual(["land"]);
    expect(inset).toHaveAttribute("viewBox", "0 0 1000 600");
    expect(tones(inset)).toEqual(["land", "district"]);
    expect(screen.getByText("shapes.inset")).toBeInTheDocument();
  });

  it("has no inset when nothing lies far offshore", () => {
    render(<CountyShape shapes={county()} />);
    expect(screen.getAllByTestId("shapes")).toHaveLength(1);
    expect(screen.queryByText("shapes.inset")).not.toBeInTheDocument();
  });

  it("says the lines are a best effort only when the fit says so", () => {
    const { rerender } = render(<CountyShape shapes={county()} />);
    expect(screen.queryByTestId("shapes-best-effort")).not.toBeInTheDocument();

    rerender(
      <CountyShape
        shapes={county({
          fit: { gapShare: 0.02, overlapShare: 0, bestEffort: true },
        })}
      />,
    );
    const note = screen.getByTestId("shapes-best-effort");
    expect(note).toHaveTextContent("shapes.bestEffort");
    expect(
      screen.getByRole("link", { name: "shapes.bestEffortSource" }),
    ).toHaveAttribute("href", "https://example.gov/districts");
  });

  it("names each source once, linking only HTTPS ones", () => {
    const shapes = county({
      districts: [
        shape("d1"),
        shape("d2"),
        shape("d3", {}, "http://example.gov/plain"),
      ],
    });
    const { container } = render(<CountyShape shapes={shapes} />);

    const lines = [...container.querySelectorAll("figcaption p")];
    expect(lines.map((p) => p.textContent?.split(" ")[0])).toEqual([
      "shapes.source",
      "shapes.source",
      "shapes.source",
    ]);
    expect(
      screen.getByRole("link", { name: "src https://example.gov/counties" }),
    ).toHaveAttribute("href", "https://example.gov/counties");
    expect(lines[2]).toHaveTextContent("src http://example.gov/plain");
    expect(
      screen.queryByRole("link", { name: "src http://example.gov/plain" }),
    ).not.toBeInTheDocument();
  });
});
