import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  CountyMap,
  type CountyMapProps,
  type MapLayer,
} from "@/components/landing/CountyMap";
import { rampFill } from "@/lib/region/map-layers";
import type { CountyThreshold } from "@/lib/graphql/counties";
import type { MapShape, RegionShapes } from "@/lib/shapes";

const mockPush = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
}));
beforeEach(() => mockPush.mockClear());

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, vars?: Record<string, unknown>) =>
      vars ? `${vars.name} — ${vars.count}` : key,
    i18n: { language: "en" },
  }),
}));

const county = (
  fips: string,
  name: string,
  signaturesRequired: number,
  shareOfRegistered: number | null,
): CountyThreshold => ({
  fips,
  name,
  gubernatorialVotes: signaturesRequired * 10,
  gubernatorialYear: 2022,
  registeredVoters: 100000,
  population: null,
  signaturesRequired,
  shareOfRegistered,
  rank: 1,
  cheapestNeighbor: null,
  sourceUrl: "https://example.gov/sov.xlsx",
  retrievedAt: "2026-09-03T00:00:00Z",
});

const COUNTIES = [
  county("06003", "Alpine County", 62, 0.0328),
  county("06057", "Nevada County", 5074, 0.0664),
  county("06037", "Los Angeles County", 238923, 0.0698),
];

/** Shaded by share of registered voters, as the page opens. */
const SHARE: MapLayer = {
  values: new Map(
    COUNTIES.flatMap((c): [string, number][] =>
      c.shareOfRegistered === null ? [] : [[c.fips, c.shareOfRegistered]],
    ),
  ),
  scale: "linear",
  describe: (c) => [`${c.signaturesRequired.toLocaleString("en-US")} required`],
};

const shape = (fipsCode: string | null, path = "M0 0 9 0 9 9Z"): MapShape => ({
  jurisdictionId: `j-${fipsCode}`,
  fipsCode,
  name: `County ${fipsCode}`,
  type: "COUNTY",
  path,
  insetPath: null,
  source: {
    name: "Counties 500K",
    url: "https://example.gov/counties",
    retrievedAt: "2026-11-27T00:00:00Z",
  },
});

const SHAPES: RegionShapes = {
  viewBox: [0, 0, 1000, 1100],
  shapes: [
    shape("06003"),
    shape("06057"),
    shape("06037"),
    // A county with no figure, and a shape with nothing to draw.
    shape("06999"),
    shape("06998", ""),
  ],
};

function renderMap(props: Partial<CountyMapProps> = {}) {
  return render(
    <CountyMap
      counties={COUNTIES}
      shapes={SHAPES}
      layer={SHARE}
      selectedFips={null}
      {...props}
    />,
  );
}

const pathFor = (fips: string) =>
  document.querySelector(`path[data-fips="${fips}"]`) as SVGPathElement;

describe("rampFill", () => {
  it("mixes the theme's ramp in CSS, so the map follows the theme", () => {
    expect(rampFill(0)).toBe(
      "color-mix(in srgb, var(--map-ramp-high) 0%, var(--map-ramp-low))",
    );
    expect(rampFill(0.426)).toContain("var(--map-ramp-high) 43%");
    expect(rampFill(1.4)).toContain("var(--map-ramp-high) 100%");
  });

  it("leaves an unknown figure unshaded, not lowest", () => {
    expect(rampFill(null)).toBe("var(--map-ramp-unshaded)");
  });
});

describe("CountyMap (#1498)", () => {
  it("draws one path per county, in the frame the sync built", () => {
    renderMap();
    const svg = screen.getByTestId("county-map");
    expect(svg).toHaveAttribute("viewBox", "0 0 1000 1100");
    // The empty path is skipped.
    expect(svg.querySelectorAll("path")).toHaveLength(4);
  });

  it("shades each county by its figure, and leaves one without unshaded", () => {
    renderMap();
    expect(pathFor("06003").style.fill).toContain("var(--map-ramp-high) 0%");
    expect(pathFor("06037").style.fill).toContain("var(--map-ramp-high) 100%");
    expect(pathFor("06999").style.fill).toBe("var(--map-ramp-unshaded)");
  });

  it("outlines the selected county in ink, on top of its neighbours", () => {
    renderMap({ selectedFips: "06003" });
    const paths = screen.getByTestId("county-map").querySelectorAll("path");
    const last = paths[paths.length - 1];
    expect(last).toHaveAttribute("data-fips", "06003");
    expect(last.style.stroke).toBe("var(--color-content)");
    expect(pathFor("06057").style.stroke).toBe("var(--color-surface)");
  });

  it("opens a county's page by clicking its shape", () => {
    renderMap();
    fireEvent.click(pathFor("06057"));
    expect(mockPush).toHaveBeenCalledWith("/region/county/06057");
  });

  it("leaves a click meant for a new tab to the browser", () => {
    renderMap();
    fireEvent.click(pathFor("06057"), { metaKey: true });
    expect(mockPush).not.toHaveBeenCalled();
    expect(pathFor("06057").closest("a")).toHaveAttribute(
      "href",
      "/region/county/06057",
    );
  });

  it("opens nothing for a shape with no county figure", () => {
    renderMap();
    fireEvent.click(pathFor("06999"));
    expect(mockPush).not.toHaveBeenCalled();
    expect(pathFor("06999").closest("a")).toBeNull();
  });

  it("keeps the drawing out of the accessibility tree", () => {
    renderMap();
    const svg = screen.getByTestId("county-map");
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveAttribute("focusable", "false");
  });

  it("names where the lines come from", () => {
    renderMap();
    expect(screen.getAllByTestId("shape-source")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Counties 500K" })).toHaveAttribute(
      "href",
      "https://example.gov/counties",
    );
  });

  it("gives every county a focusable, labelled link to its page", () => {
    // The drawing is hidden from assistive technology. These links are the
    // same information, and go where a click on a shape goes (WCAG 2.1.1).
    renderMap();
    expect(
      screen.getByRole("link", { name: "Nevada County — 5,074" }),
    ).toHaveAttribute("href", "/region/county/06057");
    expect(screen.getAllByRole("link", { name: /County — / })).toHaveLength(3);
  });

  it("reaches a county's page from the keyboard", async () => {
    renderMap();
    await userEvent.tab(); // the source link
    await userEvent.tab();
    expect(document.activeElement).toHaveAttribute(
      "href",
      "/region/county/06003",
    );
  });

  it("marks the county the ledger shows as current", () => {
    renderMap({ selectedFips: "06057" });
    expect(screen.getByRole("link", { name: /Nevada County/ })).toHaveAttribute(
      "aria-current",
      "true",
    );
  });

  it("suppresses the fill transition under prefers-reduced-motion", () => {
    renderMap({ reducedMotion: true });
    expect(pathFor("06057").style.transition).toBe("");
  });

  it("animates the fill when motion is not restricted", () => {
    renderMap();
    expect(pathFor("06057").style.transition).toBe("fill 300ms ease");
  });
});

describe("CountyMap — hover tooltip", () => {
  it("shows the county's name and requirement, and reports the hover", () => {
    const onHover = jest.fn();
    renderMap({ onHover });

    fireEvent.pointerEnter(pathFor("06057"), { clientX: 100, clientY: 50 });

    // Scoped to the tooltip: the sr-only county list carries the same figure,
    // which is the point of it existing.
    const tooltip = screen.getByRole("presentation");
    expect(within(tooltip).getByText("Nevada County")).toBeInTheDocument();
    expect(within(tooltip).getByText(/5,074/)).toBeInTheDocument();
    expect(onHover).toHaveBeenLastCalledWith("06057");
  });

  it("clears when the pointer leaves the map", () => {
    const onHover = jest.fn();
    renderMap({ onHover });

    fireEvent.pointerEnter(pathFor("06057"));
    fireEvent.pointerLeave(screen.getByTestId("county-map"));

    expect(screen.queryByRole("presentation")).not.toBeInTheDocument();
    expect(onHover).toHaveBeenLastCalledWith(null);
  });

  it("does not intercept the pointer", () => {
    // A tooltip between the cursor and the county it describes flickers in
    // and out as the pointer enters it.
    renderMap();
    fireEvent.pointerEnter(pathFor("06057"));
    expect(screen.getByRole("presentation")).toHaveClass("pointer-events-none");
  });
});

describe("CountyMap — a county figure (#1576)", () => {
  const TURNOUT: MapLayer = {
    values: new Map([
      ["06003", 61],
      ["06037", 27],
    ]),
    scale: "linear",
    describe: (c) =>
      c.fips === "06003" ? ["61%", "Turnout of registered voters"] : [],
  };

  it("shades by the figure, and leaves a county without it unshaded", () => {
    renderMap({ layer: TURNOUT });
    expect(pathFor("06003").style.fill).toContain("100%");
    expect(pathFor("06037").style.fill).toContain(" 0%");
    expect(pathFor("06057").style.fill).toBe("var(--map-ramp-unshaded)");
  });

  it("gives the figure in the tooltip, and says when a county has none", () => {
    renderMap({ layer: TURNOUT });
    fireEvent.pointerEnter(pathFor("06003"));
    const tooltip = screen.getByRole("presentation");
    expect(within(tooltip).getByText("61%")).toBeInTheDocument();
    expect(
      within(tooltip).getByText("Turnout of registered voters"),
    ).toBeInTheDocument();

    fireEvent.pointerEnter(pathFor("06057"));
    expect(
      within(screen.getByRole("presentation")).getByText(
        "counties.layers.noFigure",
      ),
    ).toBeInTheDocument();
  });
});
