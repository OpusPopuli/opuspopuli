/**
 * "Where do you live?" (#1479): county, then optionally districts, then
 * your districts and the way to your county.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { axe, toHaveNoViolations } from "jest-axe";
import { useQuery } from "@apollo/client/react";
import "@/lib/i18n";
import { WhereFlow } from "@/components/region/WhereFlow";
import { resetViewHeadingForTests } from "@/components/ui/ViewHeading";

expect.extend(toHaveNoViolations);

jest.mock("@apollo/client/react", () => ({
  // useFreshQuery reads back what the device holds when a refresh fails.
  useApolloClient: () => ({ readQuery: () => null }),
  useQuery: jest.fn(),
}));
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
// The lookup has its own tests: here, a stand-in that "finds" districts.
const mockLocated = jest.fn();
jest.mock("@/components/region/LocateForm", () => ({
  LocateForm: ({ onLocated }: { onLocated: () => void }) => (
    <button
      type="button"
      onClick={() => {
        mockLocated();
        onLocated();
      }}
    >
      find my districts
    </button>
  ),
}));

let mockState: {
  source: "account" | "device" | null;
  jurisdictions: unknown[];
} = { source: "device", jurisdictions: [] };
const mockSetCounty = jest.fn();
jest.mock("@/components/region/JurisdictionsContext", () => ({
  useJurisdictions: () => ({ ...mockState, setCounty: mockSetCounty }),
}));
let mockHome: { fips: string; name: string } | null = null;
jest.mock("@/components/region/useHomeCounty", () => ({
  useHomeCounty: () => mockHome,
}));

const mockUseQuery = useQuery as jest.Mock;
const county = (fips: string, name: string) => ({ fips, name });
let mockList: { data?: unknown; loading: boolean; error?: unknown } = {
  data: {
    countyThresholds: [
      county("06097", "Sonoma County"),
      county("06003", "Alpine County"),
    ],
  },
  loading: false,
};

beforeEach(() => {
  jest.clearAllMocks();
  resetViewHeadingForTests();
  mockState = { source: "device", jurisdictions: [] };
  mockHome = null;
  mockList = {
    data: {
      countyThresholds: [
        county("06097", "Sonoma County"),
        county("06003", "Alpine County"),
      ],
    },
    loading: false,
  };
  mockUseQuery.mockImplementation(() => mockList);
});

const h1 = () => screen.getByRole("heading", { level: 1 });

describe("WhereFlow (#1479)", () => {
  it("walks a visitor through all three steps", async () => {
    const { container, rerender } = render(<WhereFlow />);
    expect(screen.getByText("Step 1 of 3")).toBeInTheDocument();
    expect(h1()).toHaveTextContent("Where do you live?");
    expect(await axe(container)).toHaveNoViolations();

    // A pointer press, as a real tap makes: what tells the heading the
    // reader moved it, not the page loading.
    const sonoma = screen.getByRole("button", { name: "Sonoma County" });
    fireEvent.pointerDown(sonoma);
    fireEvent.click(sonoma);
    expect(mockSetCounty).toHaveBeenCalledWith("06097");
    mockHome = { fips: "06097", name: "Sonoma County" };
    rerender(<WhereFlow />);
    expect(screen.getByText("Step 2 of 3")).toBeInTheDocument();
    expect(h1()).toHaveTextContent("Your districts (optional)");
    // The step's heading takes focus, so a screen reader reads it next.
    expect(h1()).toHaveFocus();
    // Read with the heading: where the reader is in the flow.
    expect(h1()).toHaveAccessibleDescription("Step 2 of 3");
    expect(screen.getByText(/Sonoma County is set/)).toBeInTheDocument();

    fireEvent.click(screen.getByText("find my districts"));
    mockState = {
      source: "device",
      jurisdictions: [
        {
          jurisdiction: {
            id: "s3",
            name: "Sonoma County Supervisorial District 3",
          },
        },
      ],
    };
    rerender(<WhereFlow />);
    expect(screen.getByText("Step 3 of 3")).toBeInTheDocument();
    expect(h1()).toHaveTextContent("Your districts");
    expect(
      screen.getByText("Sonoma County Supervisorial District 3"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Go to Sonoma County" }),
    ).toHaveAttribute("href", "/region/county/06097");
    expect(await axe(container)).toHaveNoViolations();
  });

  it("lets the address step be skipped, leaving the county alone", () => {
    mockHome = { fips: "06097", name: "Sonoma County" };
    render(<WhereFlow />);
    fireEvent.click(screen.getByRole("button", { name: "Sonoma County" }));
    fireEvent.click(screen.getByRole("button", { name: "Skip this step" }));
    expect(mockLocated).not.toHaveBeenCalled();
    expect(screen.getByText(/You chose Sonoma County/)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Go to Sonoma County" }),
    ).toBeInTheDocument();
  });

  it("goes back from the address step to the counties", () => {
    render(<WhereFlow />);
    fireEvent.click(screen.getByRole("button", { name: "Alpine County" }));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByText("Step 1 of 3")).toBeInTheDocument();
  });

  it("filters the counties as the reader types", () => {
    render(<WhereFlow />);
    fireEvent.change(screen.getByLabelText("Search counties"), {
      target: { value: "alp" },
    });
    expect(
      screen.queryByRole("button", { name: "Sonoma County" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Alpine County" }),
    ).toBeInTheDocument();
  });

  it("offers the address when the county list can't be read", () => {
    mockList = { data: undefined, loading: false, error: new Error("down") };
    render(<WhereFlow />);
    fireEvent.click(
      screen.getByRole("button", { name: "Use an address instead" }),
    );
    expect(h1()).toHaveTextContent("Your districts (optional)");
  });

  it("doesn't blame storage when the visitor skipped every step", () => {
    mockList = { data: undefined, loading: false, error: new Error("down") };
    render(<WhereFlow />);
    fireEvent.click(
      screen.getByRole("button", { name: "Use an address instead" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Skip this step" }));
    expect(
      screen.getByText(/You haven't said where you live yet/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "See all counties" }),
    ).toHaveAttribute("href", "/region/counties");
  });

  it("sends a signed-in reader to their addresses instead", () => {
    mockState = { source: "account", jurisdictions: [] };
    render(<WhereFlow />);
    expect(
      screen.getByRole("link", { name: "Manage your addresses" }),
    ).toHaveAttribute("href", "/settings/addresses");
    expect(
      screen.queryByRole("button", { name: "Sonoma County" }),
    ).not.toBeInTheDocument();
  });

  it("waits for sign-in state before showing either", () => {
    mockState = { source: null, jurisdictions: [] };
    render(<WhereFlow />);
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });
});
