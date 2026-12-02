import { act, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { axe, toHaveNoViolations } from "jest-axe";
import i18n from "@/lib/i18n";
import { LevelNav } from "@/components/region/LevelNav";

expect.extend(toHaveNoViolations);

jest.mock("next/link", () => {
  return function MockLink({
    children,
    href,
    ...rest
  }: {
    children: React.ReactNode;
    href: string;
  }) {
    return (
      <a href={href} {...rest}>
        {children}
      </a>
    );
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

const SONOMA = {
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
};

const nav = () =>
  screen.getByRole("navigation", { name: "Levels of government" });

beforeEach(() => {
  mockJurisdictions = [];
});

describe("LevelNav (#1478)", () => {
  it("puts the county in the centre, state up a level and city down one", () => {
    render(<LevelNav current="STATE" />);
    const items = within(nav()).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual([
      "‹ StateUp a level",
      "CountyYour focus",
      "City & town ›Down a level",
    ]);
  });

  it("marks the current view and doesn't link it", () => {
    render(<LevelNav current="STATE" />);
    const current = within(nav()).getByText("State").closest("[aria-current]");
    expect(current).toHaveAttribute("aria-current", "page");
    expect(within(nav()).queryByRole("link", { name: /State/ })).toBeNull();
    expect(
      within(nav()).getByRole("link", { name: /City & town/ }),
    ).toHaveAttribute("href", "/region/city");
  });

  it("names and links the county being viewed", () => {
    render(
      <LevelNav
        current="COUNTY"
        county={{ fips: "06003", name: "Alpine County" }}
      />,
    );
    expect(within(nav()).getByText("Alpine County")).toBeInTheDocument();
    expect(within(nav()).getByRole("link", { name: /State/ })).toHaveAttribute(
      "href",
      "/region/state",
    );
  });

  it("links the reader's own county from the state and city views", () => {
    mockJurisdictions = [SONOMA];
    render(<LevelNav current="CITY" />);
    expect(
      within(nav()).getByRole("link", { name: /Sonoma County/ }),
    ).toHaveAttribute("href", "/region/county/06097");
  });

  it("links every county when the reader's own isn't known", () => {
    render(<LevelNav current="STATE" />);
    expect(within(nav()).getByRole("link", { name: /County/ })).toHaveAttribute(
      "href",
      "/region/counties",
    );
  });

  it("never offers federal (decision 2)", () => {
    render(<LevelNav current="STATE" />);
    expect(screen.queryByText(/federal/i)).not.toBeInTheDocument();
  });

  it("has no axe violations", async () => {
    mockJurisdictions = [SONOMA];
    const { container } = render(<LevelNav current="COUNTY" />);
    expect(await axe(container)).toHaveNoViolations();
  });

  it("reads in Spanish, with the county by the pattern", async () => {
    mockJurisdictions = [SONOMA];
    await act(() => i18n.changeLanguage("es"));
    try {
      render(<LevelNav current="STATE" />);
      expect(
        screen.getByRole("navigation", { name: "Niveles de gobierno" }),
      ).toBeInTheDocument();
      expect(screen.getByText("Condado de Sonoma")).toBeInTheDocument();
      expect(screen.getByText("Un nivel arriba")).toBeInTheDocument();
    } finally {
      await act(() => i18n.changeLanguage("en"));
    }
  });
});
