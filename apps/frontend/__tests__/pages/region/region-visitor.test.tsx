/**
 * The region pages for a visitor without an account (#1456).
 *
 * Signed-in behaviour is covered by each page's own test; these cover what
 * changes signed out: "Where do you live?" (#1479) instead of a settings link, supervisors
 * and legislators from the device's districts, and no guarded query.
 */
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { useQuery } from "@apollo/client/react";
import { RegionHome as RegionPage } from "@/app/region/RegionHome";
import RepresentativesPage from "@/app/region/representatives/page";
import {
  COUNTY_SUPERVISORS_AT,
  GET_REPRESENTATIVES_BY_DISTRICTS,
  MY_COUNTY_SUPERVISORS,
} from "@/lib/graphql/region";
import { GET_MY_ADDRESSES } from "@/lib/graphql/profile";

// The statewide view has its own tests (statewide-view.test.tsx); here only
// whether the home shows it matters.
jest.mock("@/components/region/statewide/StatewideView", () => ({
  // Renders what follows it, as the real view does once it's ready.
  StatewideView: ({ after }: { after?: React.ReactNode }) => (
    <>
      <div data-testid="statewide-view" />
      {after}
    </>
  ),
}));

jest.mock("@apollo/client/react", () => ({
  // useFreshQuery reads back what the device holds when a refresh fails.
  useApolloClient: () => ({ readQuery: () => null }),
  useQuery: jest.fn(),
}));
const mockReplace = jest.fn();
jest.mock("next/navigation", () => ({
  useSearchParams: () => ({ get: () => null }),
  useRouter: () => ({ replace: mockReplace, push: jest.fn() }),
}));
jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, vars?: Record<string, unknown>) =>
      vars ? `${key} ${JSON.stringify(vars)}` : key,
    i18n: { language: "en" },
  }),
}));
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
jest.mock("next/image", () => {
  return function MockImage({ alt }: { alt: string }) {
    return <span>{alt}</span>;
  };
});
jest.mock("@/components/region/RegionPageHeader", () => ({
  RegionPageHeader: ({ title }: { title?: string }) => <h1>{title}</h1>,
}));

let mockJurisdictions: unknown[] = [];
let mockError: unknown = null;
jest.mock("@/components/region/JurisdictionsContext", () => ({
  useJurisdictions: () => ({
    jurisdictions: mockJurisdictions,
    loading: false,
    error: mockError,
    source: "device",
    homeFips: jest
      .requireActual("../../utils/home-fips")
      .homeFipsOf(mockJurisdictions),
    setLocation: jest.fn(),
    clearLocation: jest.fn(),
  }),
}));

const mockUseQuery = useQuery as jest.Mock;

const row = (id: string, type: string, name: string, fipsCode?: string) => ({
  resolvedBy: "device",
  resolvedAt: "",
  jurisdiction: {
    id,
    name,
    type,
    level: "DISTRICT",
    stateCode: "CA",
    fipsCode,
  },
});

const LOCATED = [
  row("c", "COUNTY", "Sonoma County", "06097"),
  row(
    "s",
    "COUNTY_SUPERVISOR_DISTRICT",
    "Sonoma County Supervisorial District 3",
  ),
  row("a", "STATE_ASSEMBLY_DISTRICT", "California State Assembly District 2"),
  row("n", "STATE_SENATE_DISTRICT", "California State Senate District 2"),
];

const COURSEY = {
  id: "r3",
  name: "Chris Coursey",
  district: "3",
  chamber: "Board of Supervisors",
};
const WOOD = {
  id: "a2",
  name: "Jim Wood",
  district: "2",
  chamber: "Assembly",
};

/** Every query answered; skipped ones return nothing, as Apollo does. */
function answer() {
  mockUseQuery.mockImplementation(
    (document: unknown, options: { skip?: boolean } = {}) => {
      if (options.skip) return { data: undefined, loading: false };
      if (document === COUNTY_SUPERVISORS_AT) {
        return { data: { countySupervisorsAt: [COURSEY] }, loading: false };
      }
      if (document === GET_REPRESENTATIVES_BY_DISTRICTS) {
        return { data: { representativesByDistricts: [WOOD] }, loading: false };
      }
      return { data: undefined, loading: false };
    },
  );
}

/**
 * True when the page asked for the document but never ran it. The page
 * must have asked: a check that passed because nothing called the document
 * at all would prove nothing.
 */
function neverRan(document: unknown) {
  const calls = mockUseQuery.mock.calls.filter(([doc]) => doc === document);
  return (
    calls.length > 0 && calls.every(([, options]) => options?.skip === true)
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockReplace.mockReset();
  mockError = null;
  answer();
});

describe("region home, signed out (#1456, #1477)", () => {
  it("offers the statewide way in and 'Where do you live?' when the visitor has no location", () => {
    mockJurisdictions = [];
    const { container } = render(<RegionPage />);
    expect(screen.getByTestId("statewide-view")).toBeInTheDocument();
    expect(container.querySelector('a[href="/region/where"]')).not.toBeNull();
    expect(screen.queryByText("stack.noAddress.body")).not.toBeInTheDocument();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("sends a located visitor to their own county", () => {
    mockJurisdictions = LOCATED;
    render(<RegionPage />);
    expect(mockReplace).toHaveBeenCalledWith("/region/county/06097");
    expect(screen.queryByTestId("statewide-view")).not.toBeInTheDocument();
  });

  it("offers 'Where do you live?', not a dead end, when a saved location fails to load", () => {
    // A 429 or a gateway blip on jurisdictionsByIds: the visitor must still
    // be able to set or change their location.
    mockJurisdictions = [];
    mockError = new Error("Too many requests");
    const { container } = render(<RegionPage />);
    expect(container.querySelector('a[href="/region/where"]')).not.toBeNull();
  });

  it("never runs the account's supervisor query", () => {
    mockJurisdictions = LOCATED;
    render(<RegionPage />);
    expect(
      mockUseQuery.mock.calls.some(
        ([doc, options]) => doc === MY_COUNTY_SUPERVISORS && !options?.skip,
      ),
    ).toBe(false);
  });
});

describe("representatives page, signed out (#1456)", () => {
  it("offers 'Where do you live?' instead of a link to address settings", () => {
    mockJurisdictions = [];
    const { container } = render(<RepresentativesPage />);
    expect(container.querySelector('a[href="/region/where"]')).not.toBeNull();
    expect(container.querySelector('a[href="/settings/addresses"]')).toBeNull();
  });

  it("finds legislators from the device's districts, never the account's addresses", () => {
    mockJurisdictions = LOCATED;
    render(<RepresentativesPage />);
    expect(neverRan(GET_MY_ADDRESSES)).toBe(true);
    expect(neverRan(MY_COUNTY_SUPERVISORS)).toBe(true);
    const byDistricts = mockUseQuery.mock.calls.find(
      ([doc, options]) =>
        doc === GET_REPRESENTATIVES_BY_DISTRICTS && !options?.skip,
    );
    expect(byDistricts?.[1].variables).toEqual({
      stateAssemblyDistrict: "2",
      stateSenatorialDistrict: "2",
    });
    // The districts are the visitor's location: kept out of the persisted
    // Apollo cache, so Clear leaves no copy on the device.
    expect(byDistricts?.[1].fetchPolicy).toBe("no-cache");
    expect(screen.getAllByText("Jim Wood").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Chris Coursey").length).toBeGreaterThan(0);
  });
});
