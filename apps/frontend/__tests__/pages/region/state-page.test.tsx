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
import { GET_STATEWIDE_INITIATIVE } from "@/lib/graphql/counties";

jest.mock("@apollo/client/react", () => ({
  // useFreshQuery reads back what the device holds when a refresh fails.
  useApolloClient: () => ({ readQuery: () => null }),
  useQuery: jest.fn(),
}));
jest.mock("next/navigation", () => ({ usePathname: () => "/region/state" }));
// The region's names for its government (#1557); null where it names none.
let mockGovernment: unknown = null;
jest.mock("@/components/civics/CivicsContext", () => {
  const actual = jest.requireActual("@/components/civics/CivicsContext");
  return {
    ...actual,
    useCivics: () => ({ ...actual.useCivics(), government: mockGovernment }),
  };
});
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

/** The state's initiative rule, as its region declares it (#1559). */
const STATEWIDE = {
  statuteSignatures: 12_345,
  amendmentSignatures: 19_752,
  statuteShare: 0.05,
  amendmentShare: 0.08,
  denominator: "GOVERNOR_VOTES",
  votes: 246_900,
  year: 2022,
  citation: "Example Constitution, article 2",
  url: "https://law.example.gov/const/2",
  sourceUrl: "https://elections.example.gov/sov.xlsx",
  retrievedAt: "2026-09-03T00:00:00.000Z",
};
let mockStatewide: { data?: unknown; loading: boolean } = {
  data: { statewideInitiative: STATEWIDE },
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
  mockStatewide = {
    data: { statewideInitiative: STATEWIDE },
    loading: false,
  };
  mockUseQuery.mockImplementation(
    (doc: unknown, options: { skip?: boolean } = {}) => {
      if (options.skip) return { data: undefined, loading: false };
      if (doc === GET_REGION_INFO) return mockRegion;
      if (doc === GET_STATEWIDE_INITIATIVE) return mockStatewide;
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

describe("state view — the state's initiative rule (#1559)", () => {
  it("states the figures under the region's rule, with its law linked", () => {
    render(<StateLayerPage />);

    expect(screen.getByText("12,345")).toBeInTheDocument();
    expect(
      screen.getByText(/5% of the ballots cast for Governor in 2022/),
    ).toBeInTheDocument();
    expect(screen.getByText(/needs 19,752/)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Example Constitution, article 2" }),
    ).toHaveAttribute("href", "https://law.example.gov/const/2");
  });

  it("states no figure where the region declares no rule", () => {
    mockStatewide = { data: { statewideInitiative: null }, loading: false };
    render(<StateLayerPage />);

    expect(
      screen.queryByText("signatures qualify an initiative statute"),
    ).toBeNull();
  });

  it("waits for the rule, so the page doesn't move when it arrives (#1111)", () => {
    mockStatewide = { loading: true };
    render(<StateLayerPage />);

    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
  });
});

describe("state view — the legislature's chambers (#1557)", () => {
  afterEach(() => {
    mockGovernment = null;
  });

  it("names the chambers as the region does", () => {
    mockGovernment = {
      chambers: [
        {
          districtType: "STATE_ASSEMBLY_DISTRICT",
          chamber: { en: "House of Delegates" },
          member: { en: "delegate" },
        },
        {
          districtType: "STATE_SENATE_DISTRICT",
          chamber: { en: "Senate" },
          member: { en: "state senator" },
        },
      ],
      countyBoard: null,
    };
    render(<StateLayerPage />);

    expect(
      screen.getByText("State Legislature — House of Delegates and Senate"),
    ).toBeInTheDocument();
  });

  it("names no chamber where the region names none", () => {
    render(<StateLayerPage />);

    expect(screen.getByText("State Legislature")).toBeInTheDocument();
    expect(screen.queryByText(/Assembly/)).toBeNull();
  });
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

  it("waits for the outlines, so the page doesn't move when they arrive (#1111)", () => {
    mockShapeRead = { value: null, settled: false };
    const { container } = render(<StateLayerPage />);
    expect(screen.queryByTestId("shapes")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
    expect(container.querySelector(".animate-pulse")).not.toBeNull();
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
