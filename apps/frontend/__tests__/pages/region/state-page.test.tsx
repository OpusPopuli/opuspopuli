/**
 * The state view, up a level from any county (#1478): open to anyone, with
 * the level strip, the state's shape, the five destinations the header used
 * to carry (Q12), and the reader's legislators when they're located.
 */
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { useQuery } from "@apollo/client/react";
import "@/lib/i18n";
import StateLayerPage from "@/app/region/state/page";
import {
  GET_REGION_INFO,
  GET_REPRESENTATIVES_BY_DISTRICTS,
} from "@/lib/graphql/region";

jest.mock("@apollo/client/react", () => ({ useQuery: jest.fn() }));
jest.mock("next/navigation", () => ({ usePathname: () => "/region/state" }));
jest.mock("next/link", () => {
  return function MockLink({
    children,
    href,
  }: {
    children: React.ReactNode;
    href: string;
  }) {
    return <a href={href}>{children}</a>;
  };
});
jest.mock("@/components/region/LocateForm", () => ({
  VisitorLocationControl: () => null,
}));

const SHAPES = {
  viewBox: [0, 0, 10, 10],
  shapes: [
    {
      jurisdictionId: "a",
      fipsCode: "99001",
      name: "A",
      type: "COUNTY",
      path: "M0 0h9v9Z",
      insetPath: null,
      source: {
        name: "Counties",
        url: "https://example.gov/c",
        retrievedAt: "2026-11-27T00:00:00Z",
      },
    },
  ],
};

let mockShapeRead: { value: unknown; settled: boolean } = {
  value: SHAPES,
  settled: true,
};
jest.mock("@/lib/shapes/use-shape-file", () => ({
  useRegionShapesFileState: () => mockShapeRead,
}));

let mockJurisdictions: unknown[] = [];
let mockPlaceError: unknown = null;
let mockSource: "account" | "device" | null = null;
jest.mock("@/components/region/JurisdictionsContext", () => ({
  useJurisdictions: () => ({
    jurisdictions: mockJurisdictions,
    loading: false,
    error: mockPlaceError,
    source: mockSource ?? (mockJurisdictions.length ? "device" : null),
  }),
}));

let mockRegion: { data?: unknown; loading: boolean } = {
  data: { regionInfo: { id: "r", name: "Example State" } },
  loading: false,
};

const mockUseQuery = useQuery as jest.Mock;

const FIND_YOURS = "Find where you live to see your own state legislators.";

beforeEach(() => {
  mockJurisdictions = [];
  mockPlaceError = null;
  mockSource = null;
  mockShapeRead = { value: SHAPES, settled: true };
  mockRegion = {
    data: { regionInfo: { id: "r", name: "Example State" } },
    loading: false,
  };
  mockUseQuery.mockImplementation(
    (doc: unknown, options: { skip?: boolean } = {}) => {
      if (options.skip) return { data: undefined, loading: false };
      if (doc === GET_REGION_INFO) return mockRegion;
      if (doc === GET_REPRESENTATIVES_BY_DISTRICTS) {
        return {
          data: {
            representativesByDistricts: [
              {
                id: "a2",
                name: "Jim Wood",
                chamber: "Assembly",
                district: "2",
              },
            ],
          },
          loading: false,
        };
      }
      return { data: undefined, loading: false };
    },
  );
});

describe("state view (#1478)", () => {
  it("opens for a reader with no location, named by the region", () => {
    render(<StateLayerPage />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Example State" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("navigation", { name: "Levels of government" }),
    ).toBeInTheDocument();
    expect(screen.getByText(FIND_YOURS)).toBeInTheDocument();
    expect(screen.queryByText(/Jim Wood/)).not.toBeInTheDocument();
  });

  it("carries the propositions, bills and committees the header used to (Q12)", () => {
    const { container } = render(<StateLayerPage />);
    for (const href of [
      "/region/propositions",
      "/region/bills",
      "/region/legislative-committees",
    ]) {
      expect(container.querySelector(`a[href="${href}"]`)).not.toBeNull();
    }
  });

  it("draws the state's shape, hidden from assistive technology", () => {
    render(<StateLayerPage />);
    expect(screen.getByTestId("shapes")).toHaveAttribute("aria-hidden", "true");
  });

  it("shows the reader's own legislators when they're located", () => {
    mockJurisdictions = [
      {
        resolvedBy: "device",
        resolvedAt: "",
        jurisdiction: {
          id: "a",
          name: "California State Assembly District 2",
          type: "STATE_ASSEMBLY_DISTRICT",
          level: "STATE",
          stateCode: "CA",
          parent: {
            id: "ca",
            name: "California",
            type: "STATE",
            level: "STATE",
          },
        },
      },
    ];
    render(<StateLayerPage />);
    expect(
      screen.getByRole("heading", { level: 1, name: "California" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Jim Wood/)).toBeInTheDocument();
    expect(screen.queryByText(FIND_YOURS)).not.toBeInTheDocument();
  });

  it("waits for the region's name rather than show a nameless page", () => {
    mockRegion = { data: undefined, loading: true };
    render(<StateLayerPage />);
    expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
  });

  it("falls back to a generic name when the region can't be read", () => {
    mockRegion = { data: undefined, loading: false };
    render(<StateLayerPage />);
    expect(
      screen.getByRole("heading", { level: 1, name: "State" }),
    ).toBeInTheDocument();
  });

  it("holds the map's box while the outlines load", () => {
    mockShapeRead = { value: null, settled: false };
    const { container } = render(<StateLayerPage />);
    expect(screen.queryByTestId("shapes")).not.toBeInTheDocument();
    expect(container.querySelector('[class*="aspect-[10/11]"]')).not.toBeNull();
  });

  it("draws the outlines in the same box it held (#1111)", () => {
    mockShapeRead = {
      value: { ...SHAPES, viewBox: [0, 0, 1000, 400] },
      settled: true,
    };
    render(<StateLayerPage />);
    expect(screen.queryByTestId("map-placeholder")).not.toBeInTheDocument();
    const drawn = screen.getByTestId("shapes");
    expect(drawn.parentElement).toHaveClass("aspect-[10/11]");
    expect(drawn.getAttribute("style") ?? "").not.toContain("aspect-ratio");
  });

  it("draws nothing when the read came back with no outlines", () => {
    mockShapeRead = {
      value: { viewBox: [0, 0, 1, 1], shapes: [] },
      settled: true,
    };
    render(<StateLayerPage />);
    expect(screen.queryByTestId("shapes")).not.toBeInTheDocument();
    expect(screen.queryByRole("figure")).not.toBeInTheDocument();
  });

  it("doesn't tell a signed-in reader whose districts failed to find where they live", () => {
    mockPlaceError = new Error("down");
    mockSource = "account";
    render(<StateLayerPage />);
    expect(screen.queryByText(FIND_YOURS)).not.toBeInTheDocument();
  });

  it("shows the level strip in place of the breadcrumb trail", () => {
    render(<StateLayerPage />);
    expect(
      screen.getByRole("navigation", { name: "Levels of government" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Where you live")).not.toBeInTheDocument();
  });
});
