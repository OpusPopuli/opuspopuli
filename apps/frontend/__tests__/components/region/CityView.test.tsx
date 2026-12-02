import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { axe, toHaveNoViolations } from "jest-axe";
import "@/lib/i18n";
import { CityView } from "@/components/region/CityView";

expect.extend(toHaveNoViolations);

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

let mockJurisdictions: unknown[] = [];
// The reader's own county, as `useHomeCounty` names it (#1479): from
// their districts here; its own tests cover a county chosen from the list.
jest.mock("@/components/region/useHomeCounty", () => ({
  useHomeCounty: () => {
    const county = (
      mockJurisdictions as {
        jurisdiction: { type: string; name: string; fipsCode?: string };
      }[]
    ).find((j) => j.jurisdiction.type === "COUNTY")?.jurisdiction;
    return county?.fipsCode
      ? { fips: county.fipsCode, name: county.name }
      : null;
  },
}));

describe("CityView (#1478)", () => {
  beforeEach(() => {
    mockJurisdictions = [];
  });

  it("says 'Coming later' as text, not a disabled control (decision 3)", () => {
    render(<CityView />);
    expect(
      screen.getByRole("heading", { level: 1, name: "City & town" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Coming later.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Meanwhile" }),
    ).toBeInTheDocument();
  });

  it("points to the reader's own county, or to every county", () => {
    const { unmount } = render(<CityView />);
    expect(
      screen.getByRole("link", { name: "Find your county" }),
    ).toHaveAttribute("href", "/region/counties");
    unmount();

    mockJurisdictions = [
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
    ];
    render(<CityView />);
    expect(
      screen.getByRole("link", { name: "Go to Sonoma County" }),
    ).toHaveAttribute("href", "/region/county/06097");
  });

  it("has no axe violations", async () => {
    const { container } = render(<CityView />);
    expect(await axe(container)).toHaveNoViolations();
  });
});
