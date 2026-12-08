/**
 * WCAG 2.2 AA tests for the statewide county page (#1476).
 *
 * The map is aria-hidden; the search, the list and the card are what
 * assistive technology gets, and must pass on their own.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { axe, toHaveNoViolations } from "jest-axe";
import { useQuery } from "@apollo/client/react";
import "@/lib/i18n";
import { StatewideView } from "@/components/region/statewide/StatewideView";
import type { CountyThreshold } from "@/lib/graphql/counties";
import type { RegionShapes } from "@/lib/shapes";

expect.extend(toHaveNoViolations);

jest.mock("@apollo/client/react", () => ({
  // useFreshQuery reads back what the device holds when a refresh fails.
  useApolloClient: () => ({ readQuery: () => null }),
  useQuery: jest.fn(),
}));
// jsdom has no matchMedia; motion preference doesn't change what's tested.
jest.mock("@/lib/hooks", () => ({ usePrefersReducedMotion: () => false }));
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn() }),
}));
jest.mock("@/lib/shapes/use-shape-file", () => ({
  useRegionShapesFileState: () => ({ value: null, settled: true }),
}));

const county = (fips: string, name: string): CountyThreshold => ({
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
});

const COUNTIES = [
  county("99001", "Alpine County"),
  county("99002", "Sonoma County"),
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

beforeEach(() => {
  (useQuery as jest.Mock).mockReturnValue({
    data: { countyThresholds: COUNTIES },
    loading: false,
    error: undefined,
  });
});

describe("statewide county page a11y (#1476)", () => {
  it("has no violations before a county is chosen", async () => {
    const { container } = render(<StatewideView shapes={SHAPES} />);
    expect(await axe(container)).toHaveNoViolations();
  });

  it("has no violations with a county in the card", async () => {
    const { container } = render(<StatewideView shapes={SHAPES} />);
    fireEvent.focus(screen.getByRole("link", { name: "Sonoma County" }));
    expect(await axe(container)).toHaveNoViolations();
  });

  it("has no violations when nothing matches the search", async () => {
    const { container } = render(<StatewideView shapes={SHAPES} />);
    fireEvent.change(screen.getByLabelText("Search counties"), {
      target: { value: "zzz" },
    });
    expect(await axe(container)).toHaveNoViolations();
  });
});
