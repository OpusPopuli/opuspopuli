import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";

// Mock the Header component since it requires AuthProvider
jest.mock("@/components/Header", () => ({
  Header: () => <header data-testid="mock-header">Mock Header</header>,
}));

jest.mock("@/components/Footer", () => ({
  Footer: () => <footer data-testid="mock-footer">Mock Footer</footer>,
}));

// Needs Apollo, auth and i18n contexts. Its behaviour is covered by the
// CountyHero/CountyMap/CountyRail specs; here we only care that the page
// composes the two halves of the argument, and hands the hero the outlines.
let heroShapes: unknown = "unset";
jest.mock("@/components/landing/CountyHero", () => ({
  CountyHero: ({ shapes }: { shapes: unknown }) => {
    heroShapes = shapes;
    return <section data-testid="mock-county-hero">Mock hero</section>;
  },
}));

const SHAPES = { viewBox: [0, 0, 1000, 1100], shapes: [] };
const mockFetchShapes = jest.fn();
jest.mock("@/lib/server/shapes", () => ({
  fetchRegionCountyShapes: () => mockFetchShapes(),
}));

jest.mock("@/components/landing/CountyArgument", () => ({
  CountyArgument: () => (
    <section data-testid="mock-county-argument">Mock argument</section>
  ),
}));

import Home from "../app/page";

describe("Home Page", () => {
  beforeEach(async () => {
    mockFetchShapes.mockResolvedValue(SHAPES);
    // An async server component: resolve it, then render what it returns.
    render(await Home());
  });

  it("reads the county outlines on the server for the hero (#1498)", () => {
    expect(mockFetchShapes).toHaveBeenCalled();
    expect(heroShapes).toEqual(SHAPES);
  });

  it("renders the header", () => {
    expect(screen.getByTestId("mock-header")).toBeInTheDocument();
  });

  it("renders the footer", () => {
    expect(screen.getByTestId("mock-footer")).toBeInTheDocument();
  });

  it("leads with the county hero", () => {
    expect(screen.getByTestId("mock-county-hero")).toBeInTheDocument();
  });

  it("renders the argument below the hero", () => {
    expect(screen.getByTestId("mock-county-argument")).toBeInTheDocument();
  });

  // The hero has to come first: the page's claim is the county figure, and the
  // sections underneath only make sense once the reader has seen one.
  it("orders the hero before the argument", () => {
    const hero = screen.getByTestId("mock-county-hero");
    const argument = screen.getByTestId("mock-county-argument");
    expect(hero.compareDocumentPosition(argument)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });
});
