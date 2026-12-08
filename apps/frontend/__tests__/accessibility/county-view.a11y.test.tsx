/**
 * WCAG 2.2 AA tests for a county's page (#1477): your county, with the Act
 * band, and another county with nothing but its threshold.
 */
import { render } from "@testing-library/react";
import { axe, toHaveNoViolations } from "jest-axe";
import { useQuery } from "@apollo/client/react";
import "@/lib/i18n";
import { CountyView } from "@/components/region/county/CountyView";
import {
  GET_COUNTY_THRESHOLDS,
  GET_COUNTY_VIEW,
  GET_NEXT_MEETING,
  type CountyThreshold,
} from "@/lib/graphql/counties";
import { COUNTY_SUPERVISORS_AT } from "@/lib/graphql/region";

expect.extend(toHaveNoViolations);

jest.mock("@apollo/client/react", () => ({
  useQuery: jest.fn(),
  useApolloClient: () => ({ readQuery: () => null }),
}));
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
}));
jest.mock("@/lib/shapes/use-shape-file", () => ({
  useCountyShapesFileState: () => ({ value: null, settled: true }),
}));
let mockPlace: { jurisdictions: unknown[]; loading: boolean; source: unknown } =
  { jurisdictions: [], loading: false, source: null };
jest.mock("@/components/region/JurisdictionsContext", () => ({
  useJurisdictions: () => mockPlace,
}));

const SONOMA: CountyThreshold = {
  fips: "06097",
  name: "Sonoma County",
  gubernatorialVotes: 197_460,
  gubernatorialYear: 2022,
  registeredVoters: 330_000,
  population: 485_375,
  populationSource: "https://census.example/co-est2024.csv",
  populationAsOf: "2024-07-01T00:00:00.000Z",
  signaturesRequired: 19_746,
  shareOfRegistered: 0.0598,
  rank: 50,
  cheapestNeighbor: null,
  sourceUrl: "https://sos.example/sov.xlsx",
  retrievedAt: "2026-09-04T14:07:08.852Z",
};

const member = (d: string) => ({
  id: `m${d}`,
  name: `Member ${d}`,
  district: d,
  contactInfo: { email: `d${d}@county.example`, offices: [] },
});

beforeEach(() => {
  (useQuery as jest.Mock).mockImplementation(
    (doc: unknown, options: { skip?: boolean } = {}) => {
      if (options.skip) return { data: undefined, loading: false };
      if (doc === GET_COUNTY_THRESHOLDS)
        return { data: { countyThresholds: [SONOMA] }, loading: false };
      if (doc === GET_COUNTY_VIEW)
        return {
          data: {
            countyBoard: {
              fips: "06097",
              loaded: true,
              seatCount: 5,
              districtLinesLoaded: false,
              members: ["1", "2", "3", "4", "5"].map(member),
            },
          },
          loading: false,
        };
      if (doc === GET_NEXT_MEETING)
        return {
          data: {
            upcomingMeetings: [
              {
                id: "mt",
                title: "Regular Meeting",
                body: "Board of Supervisors",
                scheduledAt: "2026-12-08T00:00:00.000Z",
                agendaUrl: "https://county.example/agenda",
                publicComment: {
                  text: "PUBLIC COMMENT: Comment in person, or in writing to clerk@county.example.gov.",
                  sourceUrl: "https://county.example/agenda",
                  retrievedAt: "2026-12-06T10:00:00.000Z",
                  language: "en",
                },
              },
            ],
          },
          loading: false,
        };
      if (doc === COUNTY_SUPERVISORS_AT)
        return { data: { countySupervisorsAt: [] }, loading: false };
      return { data: undefined, loading: false };
    },
  );
});

describe("county page a11y (#1477)", () => {
  it("has no violations for your county, Act band first", async () => {
    mockPlace = {
      jurisdictions: [
        {
          resolvedBy: "device",
          resolvedAt: "",
          jurisdiction: {
            id: "c",
            name: "Sonoma County",
            type: "COUNTY",
            level: "COUNTY",
            stateCode: "CA",
            fipsCode: "06097",
          },
        },
      ],
      loading: false,
      source: "device",
    };
    const { container } = render(<CountyView fips="06097" />);
    expect(await axe(container)).toHaveNoViolations();
  });

  it("has no violations for another county", async () => {
    mockPlace = { jurisdictions: [], loading: false, source: null };
    const { container } = render(<CountyView fips="06097" />);
    expect(await axe(container)).toHaveNoViolations();
  });

  it("has no violations for a county that isn't found", async () => {
    const { container } = render(<CountyView fips="99999" />);
    expect(await axe(container)).toHaveNoViolations();
  });
});
