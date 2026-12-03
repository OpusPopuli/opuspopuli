/**
 * The region home, signed in (#1477). Visitors are covered in
 * region-visitor.test.tsx; the views it shows have their own tests.
 */
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { RegionHome as RegionPage } from "@/app/region/RegionHome";

jest.mock("@/components/region/statewide/StatewideView", () => ({
  // Renders what follows it, as the real view does once it's ready.
  StatewideView: ({ after }: { after?: React.ReactNode }) => (
    <>
      <div data-testid="statewide-view" />
      {after}
    </>
  ),
}));
jest.mock("@/components/region/LocateForm", () => ({
  LocateForm: () => <div data-testid="locate-form" />,
  VisitorLocationControl: () => <div data-testid="location-control" />,
}));

const mockReplace = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace, push: jest.fn() }),
}));
jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

let mockState: {
  jurisdictions: unknown[];
  loading: boolean;
  error: unknown;
  source: "account" | "device" | null;
} = { jurisdictions: [], loading: false, error: null, source: "account" };
jest.mock("@/components/region/JurisdictionsContext", () => ({
  useJurisdictions: () => ({
    ...mockState,
    homeFips: jest
      .requireActual("../../utils/home-fips")
      .homeFipsOf(mockState.jurisdictions),
  }),
}));

const county = (fipsCode: string) => ({
  resolvedBy: "address",
  resolvedAt: "",
  jurisdiction: {
    id: "c",
    name: "Sonoma County",
    type: "COUNTY",
    level: "COUNTY",
    stateCode: "CA",
    fipsCode,
  },
});

beforeEach(() => {
  mockReplace.mockReset();
  mockState = {
    jurisdictions: [],
    loading: false,
    error: null,
    source: "account",
  };
});

describe("RegionHome, signed in (#1477)", () => {
  it("lands a reader with a saved address in their county (Q5)", () => {
    mockState.jurisdictions = [county("06097")];
    render(<RegionPage />);
    expect(mockReplace).toHaveBeenCalledWith("/region/county/06097");
    expect(screen.queryByTestId("statewide-view")).not.toBeInTheDocument();
  });

  it("shows every county, and the address prompt, when nothing resolved", () => {
    render(<RegionPage />);
    expect(screen.getByTestId("statewide-view")).toBeInTheDocument();
    expect(screen.getByText("stack.noAddress.title")).toBeInTheDocument();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("waits, rather than flashing the statewide view, while districts load", () => {
    mockState.loading = true;
    render(<RegionPage />);
    expect(screen.queryByTestId("statewide-view")).not.toBeInTheDocument();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("shows an error when the account's districts fail", () => {
    mockState.error = new Error("down");
    render(<RegionPage />);
    expect(screen.queryByTestId("statewide-view")).not.toBeInTheDocument();
  });

  it("shows every county when districts resolved but no county among them", () => {
    mockState.jurisdictions = [
      {
        ...county(""),
        jurisdiction: {
          ...county("").jurisdiction,
          type: "STATE_SENATE_DISTRICT",
          fipsCode: null,
        },
      },
    ];
    render(<RegionPage />);
    expect(screen.getByTestId("statewide-view")).toBeInTheDocument();
    expect(mockReplace).not.toHaveBeenCalled();
  });
});
