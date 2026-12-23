/**
 * WCAG 2.2 AA for a representative with no biography (#1617, D7): the gap
 * line and the link to their official page take the bio's place.
 */
import "@testing-library/jest-dom";
import { render, screen } from "@testing-library/react";

import { axe } from "@/__tests__/utils/a11y-utils";
import RepresentativeDetailPage from "@/app/region/representatives/[id]/page";

jest.mock("next/navigation", () => ({
  usePathname: jest.fn(() => "/region"),
  useParams: () => ({ id: "rep-1" }),
}));
jest.mock("@/lib/auth-context", () => ({
  useAuth: () => ({ isAuthenticated: false, isLoading: false }),
}));
jest.mock("@apollo/client/react", () => ({
  useQuery: () => ({
    data: {
      representative: {
        id: "rep-1",
        externalId: "county-sup-1",
        name: "Jane Smith",
        chamber: "Board of Supervisors",
        district: "1",
        party: "",
        contactInfo: { website: "https://example.gov/district-1" },
        sourceUrl: "https://example.gov/board",
        createdAt: "2024-01-01T00:00:00Z",
        updatedAt: "2024-01-01T00:00:00Z",
      },
    },
    loading: false,
    error: undefined,
  }),
}));

describe("Representative with no biography — WCAG 2.2 AA", () => {
  it("has no axe violations", async () => {
    const { container } = render(<RepresentativeDetailPage />);
    expect(
      screen.getByText(/We have no biography of this member/),
    ).toBeInTheDocument();
    // heading-order is off for this page only: its section titles are h3s
    // directly under the h1, with h4s beneath them, on all four detail pages
    // and before #1617. Fixing it means restructuring those pages, so it is
    // tracked on its own (#1623) rather than folded into the bio fallback.
    expect(
      await axe(container, { rules: { "heading-order": { enabled: false } } }),
    ).toHaveNoViolations();
  });
});
