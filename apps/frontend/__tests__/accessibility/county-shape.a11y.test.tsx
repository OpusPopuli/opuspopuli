/**
 * WCAG 2.2 AA tests for the county drawing (#1498).
 *
 * The map is a picture of what the page also says in text (decision 5 in
 * docs/plans/county-map-first.md), so the drawing itself must stay out of
 * the accessibility tree, and what is exposed — the best-effort note and
 * the source links — must pass on its own.
 */

import { render } from "@testing-library/react";
import { axe, toHaveNoViolations } from "jest-axe";
import { CountyShape } from "@/components/map/CountyShape";
import { CountyMap } from "@/components/landing/CountyMap";
import type { CountyShapes, MapShape } from "@/lib/shapes";

expect.extend(toHaveNoViolations);

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn() }),
}));
jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

const shape = (id: string, insetPath: string | null = null): MapShape => ({
  jurisdictionId: id,
  fipsCode: null,
  name: id,
  type: "COUNTY_SUPERVISOR_DISTRICT",
  path: "M0 0 9 0 9 9Z",
  insetPath,
  source: {
    name: "Supervisorial districts",
    url: "https://example.gov/districts",
    retrievedAt: "2026-11-27T00:00:00Z",
  },
});

const SHAPES: CountyShapes = {
  fips: "99001",
  viewBox: [0, 0, 1000, 800],
  outline: shape("county", "M0 0 5 0 5 5Z"),
  districts: [shape("d1"), shape("d2")],
  inset: { viewBox: [0, 0, 1000, 600] },
  fit: { gapShare: 0.02, overlapShare: 0, bestEffort: true },
};

describe("CountyShape accessibility (#1498)", () => {
  it("has no axe violations, with an inset and a best-effort note", async () => {
    const { container } = render(
      <CountyShape shapes={SHAPES} highlightId="d1" />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it("keeps every drawing out of the accessibility tree", () => {
    const { container } = render(<CountyShape shapes={SHAPES} />);
    for (const svg of container.querySelectorAll("svg")) {
      expect(svg.closest("[aria-hidden='true']")).not.toBeNull();
      expect(svg.getAttribute("focusable")).toBe("false");
    }
  });
});

describe("statewide CountyMap accessibility (#1498)", () => {
  it("has no axe violations: a hidden drawing and a list of real controls", async () => {
    const county = {
      fips: "99001",
      name: "A County",
      gubernatorialVotes: 1000,
      gubernatorialYear: 2022,
      registeredVoters: 2000,
      population: null,
      signaturesRequired: 100,
      shareOfRegistered: 0.05,
      rank: 1,
      cheapestNeighbor: null,
      sourceUrl: "https://example.gov/sov.xlsx",
      retrievedAt: "2026-09-03T00:00:00Z",
    };
    const { container } = render(
      <CountyMap
        counties={[county]}
        shapes={{
          viewBox: [0, 0, 1000, 1100],
          shapes: [{ ...shape("a"), fipsCode: "99001", type: "COUNTY" }],
        }}
        layer={{
          values: new Map([["99001", 0.05]]),
          scale: "linear",
          describe: () => ["100 signatures required"],
        }}
        selectedFips="99001"
      />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});
