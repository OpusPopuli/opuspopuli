/**
 * The reader's own county, named (#1479): by their districts, or, for a
 * county chosen without an address, by the public county list.
 */
import { renderHook } from "@testing-library/react";
import { useQuery } from "@apollo/client/react";
import { useHomeCounty } from "@/components/region/useHomeCounty";

jest.mock("@apollo/client/react", () => ({
  // useFreshQuery reads back what the device holds when a refresh fails.
  useApolloClient: () => ({ readQuery: () => null }),
  useQuery: jest.fn(),
}));

let mockState: { jurisdictions: unknown[]; homeFips: string | null } = {
  jurisdictions: [],
  homeFips: null,
};
jest.mock("@/components/region/JurisdictionsContext", () => ({
  useJurisdictions: () => mockState,
}));

const mockUseQuery = useQuery as jest.Mock;
const LIST = {
  countyThresholds: [{ fips: "06003", name: "Alpine County" }],
};

beforeEach(() => {
  mockUseQuery.mockReset();
  mockUseQuery.mockImplementation((_doc, options: { skip?: boolean }) =>
    options.skip ? { data: undefined } : { data: LIST },
  );
});

it("is nothing when the reader has no county", () => {
  mockState = { jurisdictions: [], homeFips: null };
  const { result } = renderHook(() => useHomeCounty());
  expect(result.current).toBeNull();
  expect(mockUseQuery.mock.calls.at(-1)[1].skip).toBe(true);
});

it("names the county from the reader's districts, without the list", () => {
  mockState = {
    homeFips: "06097",
    jurisdictions: [
      {
        jurisdiction: {
          type: "COUNTY",
          name: "Sonoma County",
          fipsCode: "06097",
        },
      },
    ],
  };
  const { result } = renderHook(() => useHomeCounty());
  expect(result.current).toEqual({ fips: "06097", name: "Sonoma County" });
  expect(mockUseQuery.mock.calls.at(-1)[1].skip).toBe(true);
});

it("names a county chosen without an address from the public list", () => {
  mockState = { jurisdictions: [], homeFips: "06003" };
  const { result } = renderHook(() => useHomeCounty());
  expect(result.current).toEqual({ fips: "06003", name: "Alpine County" });
});

it("is nothing for a code the list doesn't have", () => {
  mockState = { jurisdictions: [], homeFips: "99999" };
  const { result } = renderHook(() => useHomeCounty());
  expect(result.current).toBeNull();
});
