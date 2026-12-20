/**
 * WCAG 2.2 AA tests for where the data comes from (#1600): a county's
 * sources page and the statewide index, each with a source we read, one we
 * can't, and one with a gap.
 */
import { render, screen } from "@testing-library/react";
import { axe, toHaveNoViolations } from "jest-axe";
import { useQuery } from "@apollo/client/react";
import "@/lib/i18n";
import {
  CountySourcesView,
  DataSourcesIndexView,
} from "@/components/region/sources/SourcesViews";
import {
  GET_COUNTY_DATA_SOURCES,
  GET_DATA_SOURCES_INDEX,
  type RegionDataSources,
} from "@/lib/graphql/data-sources";

expect.extend(toHaveNoViolations);

jest.mock("@apollo/client/react", () => ({
  useQuery: jest.fn(),
  useApolloClient: () => ({ readQuery: () => null }),
}));

const NAPA: RegionDataSources = {
  regionId: "california-napa",
  regionName: "Napa County",
  fips: "06055",
  sources: [
    {
      dataType: "meetings",
      status: "READ",
      publisherName: "Napa County Board of Supervisors (Legistar)",
      publisherUrl: "https://napa.legistar.com/Calendar.aspx",
      method: "API",
      lastCheckedAt: "2026-12-20T10:00:00.000Z",
      lastReadAt: "2026-12-20T10:00:00.000Z",
      reason: null,
      checkedOn: null,
      gaps: [
        {
          field: "upcomingMeetings",
          reason: "login-required",
          checkedOn: "2026-12-19",
        },
      ],
    },
    {
      dataType: "campaign_finance",
      status: "UNAVAILABLE",
      publisherName: "Napa County Elections Division",
      publisherUrl: "https://www.napacounty.gov/405/Campaign-Statements",
      method: "WEB_PAGE",
      lastCheckedAt: null,
      lastReadAt: null,
      reason: "browser-check",
      checkedOn: "2026-12-16",
      gaps: [],
    },
  ],
};
const CALIFORNIA: RegionDataSources = {
  regionId: "california",
  regionName: "California",
  fips: "06",
  sources: [{ ...NAPA.sources[0], dataType: "bills", gaps: [] }],
};

beforeEach(() => {
  (useQuery as jest.Mock).mockImplementation((doc: unknown) => {
    if (doc === GET_COUNTY_DATA_SOURCES)
      return { data: { countyDataSources: NAPA }, loading: false };
    if (doc === GET_DATA_SOURCES_INDEX)
      return {
        data: { dataSourcesIndex: [CALIFORNIA, NAPA] },
        loading: false,
      };
    return { data: undefined, loading: false };
  });
});

describe("data sources accessibility (#1600)", () => {
  it("a county's sources page has no WCAG 2.2 AA violations", async () => {
    const { container } = render(<CountySourcesView fips="06055" />);

    expect(
      screen.getByRole("heading", { name: "Napa County: data sources" }),
    ).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("the statewide index has no WCAG 2.2 AA violations", async () => {
    const { container } = render(<DataSourcesIndexView />);

    expect(
      screen.getByRole("heading", { level: 2, name: "Statewide" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Counties" }),
    ).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("a county this node doesn't cover says so", async () => {
    (useQuery as jest.Mock).mockReturnValue({
      data: { countyDataSources: null },
      loading: false,
    });
    const { container } = render(<CountySourcesView fips="06001" />);

    expect(
      screen.getByText("We don't publish data for this county yet."),
    ).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });
});
