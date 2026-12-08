import { act, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { useQuery } from "@apollo/client/react";
import i18n from "@/lib/i18n";
import { StatewideView } from "@/components/region/statewide/StatewideView";
import type { CountyThreshold } from "@/lib/graphql/counties";
import type { RegionShapes } from "@/lib/shapes";

// jsdom has no PointerEvent, so `pointerType` would never reach a handler
// and every tap would read as a mouse. The smallest stand-in that carries it.
if (typeof globalThis.PointerEvent === "undefined") {
  class PointerEventStandIn extends MouseEvent {
    readonly pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerType = init.pointerType ?? "";
    }
  }
  globalThis.PointerEvent = PointerEventStandIn as typeof PointerEvent;
}

jest.mock("@apollo/client/react", () => ({
  // useFreshQuery reads back what the device holds when a refresh fails.
  useApolloClient: () => ({ readQuery: () => null }),
  useQuery: jest.fn(),
}));
// jsdom has no matchMedia; motion preference doesn't change what's tested.
jest.mock("@/lib/hooks", () => ({ usePrefersReducedMotion: () => false }));

const mockPush = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
}));

// The view reads the outlines itself unless handed them; tests hand them
// in, or set what the browser read returns.
let mockShapeRead: { value: unknown; settled: boolean } = {
  value: null,
  settled: true,
};
jest.mock("@/lib/shapes/use-shape-file", () => ({
  useRegionShapesFileState: () => mockShapeRead,
}));

jest.mock("next/link", () => {
  return function MockLink({
    children,
    href,
    ...rest
  }: {
    children: React.ReactNode;
    href: string;
  }) {
    return (
      <a href={href} {...rest}>
        {children}
      </a>
    );
  };
});

const mockUseQuery = useQuery as jest.Mock;

const county = (
  fips: string,
  name: string,
  overrides: Partial<CountyThreshold> = {},
): CountyThreshold => ({
  fips,
  name,
  gubernatorialVotes: 1000,
  gubernatorialYear: 2022,
  registeredVoters: 2000,
  population: 5000,
  populationSource: "https://example.gov/population.csv",
  populationAsOf: "2025-07-01T00:00:00.000Z",
  signaturesRequired: 100,
  shareOfRegistered: 0.05,
  rank: 1,
  cheapestNeighbor: null,
  sourceUrl: "https://example.gov/statement-of-vote.xlsx",
  retrievedAt: "2026-09-04T14:07:08.852Z",
  ...overrides,
});

const COUNTIES = [
  county("99003", "Yolo County", { population: 220000 }),
  county("99001", "Alpine County", {
    population: null,
    populationSource: null,
    populationAsOf: null,
  }),
  county("99002", "Sonoma County", { signaturesRequired: 24103 }),
];

const SHAPES: RegionShapes = {
  viewBox: [0, 0, 100, 100],
  shapes: COUNTIES.map((c) => ({
    jurisdictionId: `j-${c.fips}`,
    fipsCode: c.fips,
    name: c.name,
    type: "COUNTY",
    path: "M0 0 9 0 9 9Z",
    insetPath: null,
    source: {
      name: "County boundaries",
      url: "https://example.gov/counties",
      retrievedAt: "2026-11-27T00:00:00Z",
    },
  })),
};

function setup(
  result: { data?: unknown; loading?: boolean; error?: unknown } = {
    data: { countyThresholds: COUNTIES },
  },
) {
  mockUseQuery.mockReturnValue({ loading: false, error: undefined, ...result });
}

const listLinks = () =>
  within(screen.getByTestId("county-list"))
    .getAllByRole("link")
    .map((link) => link.textContent);

const mapPath = (fips: string) =>
  screen.getByTestId("statewide-map").querySelector(`[data-fips="${fips}"]`)!;

/** Stands in for layout jsdom doesn't do: how big the county is drawn. */
function drawnAt(element: Element, size: number) {
  element.getBoundingClientRect = () =>
    ({ width: size, height: size }) as DOMRect;
}

beforeEach(() => {
  mockPush.mockReset();
  mockShapeRead = { value: null, settled: true };
  Element.prototype.scrollIntoView = jest.fn();
});

describe("StatewideView (#1476)", () => {
  it("lists every county alphabetically, with the count", () => {
    setup();
    render(<StatewideView shapes={SHAPES} />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Find your county" }),
    ).toBeInTheDocument();
    expect(listLinks()).toEqual([
      "Alpine County",
      "Sonoma County",
      "Yolo County",
    ]);
    expect(screen.getByTestId("county-count")).toHaveTextContent("3 counties");
    expect(screen.getByRole("link", { name: "Sonoma County" })).toHaveAttribute(
      "href",
      "/region/county/99002",
    );
  });

  it("says the counties are the device's saved copy when their check failed, and still lists them (#1551)", () => {
    // Apollo keeps the cached answer beside a failed check.
    setup({
      data: { countyThresholds: COUNTIES },
      error: new Error("offline"),
    });
    render(<StatewideView shapes={SHAPES} />);
    expect(
      screen.getByText("Saved copy: this couldn’t be updated just now."),
    ).toBeInTheDocument();
    expect(listLinks()).toHaveLength(3);
  });

  it("says nothing of a saved copy when the counties are current", () => {
    setup();
    render(<StatewideView shapes={SHAPES} />);
    expect(screen.queryByText(/Saved copy/)).not.toBeInTheDocument();
  });

  it("filters as the reader types, and announces the count politely", () => {
    setup();
    render(<StatewideView shapes={SHAPES} />);
    fireEvent.change(screen.getByLabelText("Search counties"), {
      target: { value: "son" },
    });
    expect(listLinks()).toEqual(["Sonoma County"]);
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("1 county");
    expect(status).toHaveAttribute("aria-live", "polite");
  });

  it("says nothing matched instead of drawing an empty list", () => {
    setup();
    render(<StatewideView shapes={SHAPES} />);
    fireEvent.change(screen.getByLabelText("Search counties"), {
      target: { value: "zzz" },
    });
    expect(screen.queryByTestId("county-list")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "No county matches “zzz”.",
    );
  });

  it("previews a county when the reader moves to it in the list", () => {
    setup();
    render(<StatewideView shapes={SHAPES} />);
    expect(screen.getByTestId("county-preview")).toHaveTextContent(
      "Point at a county",
    );

    fireEvent.focus(screen.getByRole("link", { name: "Sonoma County" }));

    const card = screen.getByTestId("county-preview");
    expect(
      within(card).getByRole("heading", { name: "Sonoma County" }),
    ).toBeInTheDocument();
    expect(card).toHaveTextContent("24,103");
    expect(
      within(card).getByRole("link", { name: "Open Sonoma County" }),
    ).toHaveAttribute("href", "/region/county/99002");
    // Each figure links to its own record (plan §3): population and the
    // vote totals are separate publications.
    expect(
      within(card).getByRole("link", { name: "Source for Population" }),
    ).toHaveAttribute("href", "https://example.gov/population.csv");
    expect(
      within(card).getByRole("link", {
        name: "Source for Signatures for a county initiative",
      }),
    ).toHaveAttribute("href", "https://example.gov/statement-of-vote.xlsx");
    // What each date means: the moment the figure describes, or when the
    // record was read.
    expect(card).toHaveTextContent(/as of Jul 1, 2025/);
    expect(card).toHaveTextContent(/retrieved Sep 4, 2026/);
    // The map fills the same county and outlines it on top.
    expect(mapPath("99002")).toHaveAttribute("data-active", "true");
    expect(screen.getByTestId("active-outline")).toHaveAttribute(
      "d",
      mapPath("99002").getAttribute("d"),
    );
  });

  it("shows no population row for a county without the figure (plan §3)", () => {
    setup();
    render(<StatewideView shapes={SHAPES} />);
    fireEvent.focus(screen.getByRole("link", { name: "Alpine County" }));
    const card = screen.getByTestId("county-preview");
    expect(within(card).queryByText("Population")).not.toBeInTheDocument();
    expect(
      within(card).getByText("Signatures for a county initiative"),
    ).toBeInTheDocument();
  });

  it("previews on hover and opens on click", () => {
    setup();
    render(<StatewideView shapes={SHAPES} />);
    fireEvent.pointerOver(mapPath("99003"), { pointerType: "mouse" });
    expect(screen.getByTestId("county-preview")).toHaveTextContent(
      "Yolo County",
    );

    fireEvent.pointerDown(mapPath("99003"), { pointerType: "mouse" });
    fireEvent.click(mapPath("99003"));
    expect(mockPush).toHaveBeenCalledWith("/region/county/99003");
  });

  it("opens a county on tap (Q1)", () => {
    setup();
    render(<StatewideView shapes={SHAPES} />);
    drawnAt(mapPath("99002"), 80);
    fireEvent.pointerDown(mapPath("99002"), { pointerType: "touch" });
    fireEvent.click(mapPath("99002"));
    expect(mockPush).toHaveBeenCalledWith("/region/county/99002");
  });

  it("previews instead of opening a county too small to tap on purpose", () => {
    setup();
    render(<StatewideView shapes={SHAPES} />);
    drawnAt(mapPath("99001"), 12);
    fireEvent.pointerDown(mapPath("99001"), { pointerType: "touch" });
    fireEvent.click(mapPath("99001"));
    expect(mockPush).not.toHaveBeenCalled();
    // The card's link is the confirmation.
    expect(
      screen.getByRole("link", { name: "Open Alpine County" }),
    ).toBeInTheDocument();
  });

  it("brings the card into view when a small-county tap previews (phone)", () => {
    setup();
    render(<StatewideView shapes={SHAPES} />);
    drawnAt(mapPath("99001"), 12);
    fireEvent.pointerDown(mapPath("99001"), { pointerType: "touch" });
    fireEvent.click(mapPath("99001"));
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it("keeps the counties in one order when one is previewed, so a click isn't lost", () => {
    setup();
    render(<StatewideView shapes={SHAPES} />);
    const order = () =>
      Array.from(
        screen.getByTestId("statewide-map").querySelectorAll("[data-fips]"),
      ).map((path) => path.getAttribute("data-fips"));
    const before = order();
    fireEvent.pointerOver(mapPath("99003"), { pointerType: "mouse" });
    expect(order()).toEqual(before);
    expect(screen.getByTestId("active-outline")).toHaveStyle({
      pointerEvents: "none",
    });
  });

  it("doesn't treat the start of a tap as a hover", () => {
    setup();
    render(<StatewideView shapes={SHAPES} />);
    fireEvent.pointerOver(mapPath("99003"), { pointerType: "touch" });
    expect(screen.getByTestId("county-preview")).toHaveTextContent(
      "Point at a county",
    );
  });

  it("still opens a small county on a mouse click, where aim is precise", () => {
    setup();
    render(<StatewideView shapes={SHAPES} />);
    drawnAt(mapPath("99001"), 12);
    fireEvent.pointerDown(mapPath("99001"), { pointerType: "mouse" });
    fireEvent.click(mapPath("99001"));
    expect(mockPush).toHaveBeenCalledWith("/region/county/99001");
  });

  it("shows no population row when its own source isn't known (plan §3)", () => {
    setup({
      data: {
        countyThresholds: [
          county("99009", "Lone County", {
            population: 1234,
            populationSource: null,
          }),
        ],
      },
    });
    render(<StatewideView shapes={SHAPES} />);
    fireEvent.focus(screen.getByRole("link", { name: "Lone County" }));
    const card = screen.getByTestId("county-preview");
    expect(within(card).queryByText("Population")).not.toBeInTheDocument();
    expect(card).not.toHaveTextContent("1,234");
  });

  it("says why the list is missing when no county is loaded", () => {
    setup({ data: { countyThresholds: [] } });
    render(<StatewideView shapes={SHAPES} />);
    expect(
      screen.getByText(/The list of counties isn't available right now/),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("county-preview")).not.toBeInTheDocument();
  });

  it("reads the outlines itself when not handed them", () => {
    setup();
    mockShapeRead = { value: SHAPES, settled: true };
    render(<StatewideView />);
    expect(screen.getByTestId("statewide-map")).toBeInTheDocument();
  });

  it("fills in the map and list together, holding the map's column meanwhile, and gives it up if the outlines fail (#1111)", () => {
    setup();
    mockShapeRead = { value: null, settled: false };
    const { container, rerender } = render(<StatewideView />);
    // The heading at once; the map and list together, once both are read.
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    expect(screen.queryByTestId("county-list")).not.toBeInTheDocument();
    expect(container.querySelector(".animate-pulse")).not.toBeNull();
    expect(container.firstChild).toHaveClass("lg:grid-cols-2");

    mockShapeRead = { value: null, settled: true };
    rerender(<StatewideView />);
    expect(container.firstChild).not.toHaveClass("lg:grid-cols-2");
    expect(listLinks()).toHaveLength(3);
  });

  it("works without the map when the shapes couldn't be read", () => {
    setup();
    render(<StatewideView />);
    expect(screen.queryByTestId("statewide-map")).not.toBeInTheDocument();
    expect(listLinks()).toHaveLength(3);
  });

  it("hides the map from assistive technology", () => {
    setup();
    render(<StatewideView shapes={SHAPES} />);
    expect(screen.getByTestId("statewide-map")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
  });

  it("shows a skeleton while the counties load, and an error when they fail", () => {
    setup({ loading: true });
    const { rerender } = render(<StatewideView shapes={SHAPES} />);
    expect(screen.queryByTestId("county-list")).not.toBeInTheDocument();

    setup({ error: new Error("down") });
    rerender(<StatewideView shapes={SHAPES} />);
    expect(screen.queryByTestId("county-list")).not.toBeInTheDocument();
    expect(screen.queryByTestId("county-preview")).not.toBeInTheDocument();
  });
});

describe("StatewideView in Spanish", () => {
  beforeEach(async () => {
    await act(() => i18n.changeLanguage("es"));
  });
  afterEach(async () => {
    await act(() => i18n.changeLanguage("en"));
  });

  it("names counties by the pattern, not by translating them", () => {
    setup();
    render(<StatewideView shapes={SHAPES} />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Encuentra tu condado" }),
    ).toBeInTheDocument();
    expect(listLinks()).toEqual([
      "Condado de Alpine",
      "Condado de Sonoma",
      "Condado de Yolo",
    ]);
    expect(screen.getByRole("status")).toHaveTextContent("3 condados");
  });

  it("searches the names as shown", () => {
    setup();
    render(<StatewideView shapes={SHAPES} />);
    fireEvent.change(screen.getByLabelText("Buscar condados"), {
      target: { value: "yolo" },
    });
    expect(listLinks()).toEqual(["Condado de Yolo"]);
    expect(screen.getByRole("status")).toHaveTextContent("1 condado");
  });
});

describe("StatewideView appears once (#1111)", () => {
  it("shows what follows it only with the view, never beside the skeleton", () => {
    setup({ loading: true });
    const { rerender } = render(
      <StatewideView shapes={SHAPES} after={<p>after the view</p>} />,
    );
    expect(screen.queryByText("after the view")).not.toBeInTheDocument();

    setup();
    rerender(<StatewideView shapes={SHAPES} after={<p>after the view</p>} />);
    expect(screen.getByText("after the view")).toBeInTheDocument();
  });
});
