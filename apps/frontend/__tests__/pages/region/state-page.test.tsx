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
jest.mock("@/lib/shapes/use-shape-file", () => ({
  useRegionShapesFile: () => ({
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
  }),
}));

let mockJurisdictions: unknown[] = [];
jest.mock("@/components/region/JurisdictionsContext", () => ({
  useJurisdictions: () => ({
    jurisdictions: mockJurisdictions,
    loading: false,
    source: mockJurisdictions.length ? "device" : null,
  }),
}));

const mockUseQuery = useQuery as jest.Mock;

beforeEach(() => {
  mockJurisdictions = [];
  mockUseQuery.mockImplementation(
    (doc: unknown, options: { skip?: boolean } = {}) => {
      if (options.skip) return { data: undefined, loading: false };
      if (doc === GET_REGION_INFO) {
        return {
          data: { regionInfo: { id: "r", name: "Example State" } },
          loading: false,
        };
      }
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
    expect(
      screen.getByText(
        "Find where you live to see your own state legislators.",
      ),
    ).toBeInTheDocument();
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
    expect(
      screen.queryByText(
        "Find where you live to see your own state legislators.",
      ),
    ).not.toBeInTheDocument();
  });
});
