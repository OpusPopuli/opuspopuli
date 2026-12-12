import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import i18n from "@/lib/i18n";
import { PetitionSidebar } from "@/components/map/PetitionSidebar";
import type {
  PetitionMapMarker,
  PetitionMapStats,
} from "@/lib/graphql/documents";

const mockMarkers: PetitionMapMarker[] = [
  {
    id: "doc-1",
    latitude: 37.7749,
    longitude: -122.4194,
    documentType: "petition",
    createdAt: "2024-06-01T00:00:00Z",
  },
  {
    id: "doc-2",
    latitude: 34.0522,
    longitude: -118.2437,
    documentType: "proposition",
    createdAt: "2024-06-15T00:00:00Z",
  },
  {
    id: "doc-3",
    latitude: 36.7783,
    longitude: -119.4179,
    createdAt: "2024-06-10T00:00:00Z",
  },
];

const mockStats: PetitionMapStats = {
  totalPetitions: 42,
  totalWithLocation: 35,
  recentPetitions: 8,
};

describe("PetitionSidebar", () => {
  const defaultProps = {
    markers: mockMarkers,
    stats: mockStats,
    selectedMarker: null,
    onSelect: jest.fn(),
    loading: false,
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders petition count in header", () => {
    render(<PetitionSidebar {...defaultProps} />);

    expect(
      screen.getByText(`All petitions (${mockMarkers.length})`),
    ).toBeInTheDocument();
  });

  it("renders all petition list items", () => {
    render(<PetitionSidebar {...defaultProps} />);

    expect(screen.getAllByRole("option")).toHaveLength(mockMarkers.length);
  });

  it("renders petition type and truncated ID", () => {
    render(<PetitionSidebar {...defaultProps} />);

    // doc-1 has documentType "petition"
    expect(screen.getByText(/Petition · doc-1/)).toBeInTheDocument();
    // doc-2 has documentType "proposition"
    expect(screen.getByText(/Proposition · doc-2/)).toBeInTheDocument();
  });

  it("renders fallback type for markers without documentType", () => {
    render(<PetitionSidebar {...defaultProps} />);

    // doc-3 has no documentType, should show "Petition"
    expect(screen.getByText(/Petition · doc-3/)).toBeInTheDocument();
  });

  it("renders stats footer with correct values", () => {
    render(<PetitionSidebar {...defaultProps} />);

    expect(screen.getByText("42")).toBeInTheDocument();
    expect(screen.getByText("35")).toBeInTheDocument();
    expect(screen.getByText("8")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument(); // In View count
    expect(screen.getByText("Total petitions")).toBeInTheDocument();
    expect(screen.getByText("With location")).toBeInTheDocument();
    expect(screen.getByText("Recent (7d)")).toBeInTheDocument();
    expect(screen.getByText("In view")).toBeInTheDocument();
  });

  it("renders dash for stats when null", () => {
    render(<PetitionSidebar {...defaultProps} stats={null} />);

    const dashes = screen.getAllByText("—");
    expect(dashes.length).toBe(3); // totalPetitions, totalWithLocation, recentPetitions
  });

  it("shows selected petition detail when marker is selected", () => {
    render(
      <PetitionSidebar {...defaultProps} selectedMarker={mockMarkers[0]} />,
    );

    expect(screen.getByText("Selected petition")).toBeInTheDocument();
    expect(screen.getByText("doc-1...")).toBeInTheDocument();
    expect(screen.getByText("Document ID")).toBeInTheDocument();
    expect(screen.getByText("Scanned")).toBeInTheDocument();
  });

  it("does not show selected detail when no marker selected", () => {
    render(<PetitionSidebar {...defaultProps} />);

    expect(screen.queryByText("Selected petition")).not.toBeInTheDocument();
  });

  it("calls onSelect when clicking a petition item", async () => {
    const user = userEvent.setup();
    const onSelect = jest.fn();

    render(<PetitionSidebar {...defaultProps} onSelect={onSelect} />);

    const items = screen.getAllByRole("option");
    await user.click(items[0]);

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ id: expect.any(String) }),
    );
  });

  it("calls onSelect with null when clicking already-selected item", async () => {
    const user = userEvent.setup();
    const onSelect = jest.fn();

    render(
      <PetitionSidebar
        {...defaultProps}
        selectedMarker={mockMarkers[0]}
        onSelect={onSelect}
      />,
    );

    // Find the option for doc-1 and click it
    const items = screen.getAllByRole("option");
    const selectedItem = items.find(
      (item) => item.getAttribute("aria-selected") === "true",
    );
    expect(selectedItem).toBeTruthy();

    await user.click(selectedItem!);

    expect(onSelect).toHaveBeenCalledWith(null);
  });

  it("handles keyboard selection with Enter", async () => {
    const user = userEvent.setup();
    const onSelect = jest.fn();

    render(<PetitionSidebar {...defaultProps} onSelect={onSelect} />);

    const items = screen.getAllByRole("option");
    items[0].focus();
    await user.keyboard("{Enter}");

    expect(onSelect).toHaveBeenCalled();
  });

  it("handles keyboard selection with Space", async () => {
    const user = userEvent.setup();
    const onSelect = jest.fn();

    render(<PetitionSidebar {...defaultProps} onSelect={onSelect} />);

    const items = screen.getAllByRole("option");
    items[0].focus();
    await user.keyboard(" ");

    expect(onSelect).toHaveBeenCalled();
  });

  it("shows loading state when loading with no markers", () => {
    render(<PetitionSidebar {...defaultProps} markers={[]} loading={true} />);

    expect(screen.getByText("Loading petitions...")).toBeInTheDocument();
  });

  it("shows empty state when not loading with no markers", () => {
    render(<PetitionSidebar {...defaultProps} markers={[]} loading={false} />);

    expect(
      screen.getByText("No petitions scanned in this area yet"),
    ).toBeInTheDocument();
  });

  it("marks selected item with aria-selected true", () => {
    render(
      <PetitionSidebar {...defaultProps} selectedMarker={mockMarkers[0]} />,
    );

    const items = screen.getAllByRole("option");
    const selectedItems = items.filter(
      (item) => item.getAttribute("aria-selected") === "true",
    );
    expect(selectedItems).toHaveLength(1);
  });
});

describe("PetitionSidebar dates in the reader's language (#1547)", () => {
  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("gives each petition's date in Spanish, on its own day", async () => {
    await i18n.changeLanguage("es");
    render(
      <PetitionSidebar
        markers={mockMarkers}
        stats={mockStats}
        selectedMarker={mockMarkers[1]}
        onSelect={jest.fn()}
        loading={false}
      />,
    );
    expect(screen.getAllByText("15 de junio de 2024")).toHaveLength(2);
  });

  it("names everything in Spanish, with counts grouped as Spanish readers expect", async () => {
    await i18n.changeLanguage("es");
    render(
      <PetitionSidebar
        markers={mockMarkers}
        stats={{ ...mockStats, totalPetitions: 12345 }}
        selectedMarker={mockMarkers[0]}
        onSelect={jest.fn()}
        loading={false}
      />,
    );
    expect(screen.getByText("Petición seleccionada")).toBeInTheDocument();
    expect(screen.getByText("Todas las peticiones (3)")).toBeInTheDocument();
    expect(screen.getByText("Peticiones en total")).toBeInTheDocument();
    expect(screen.getByText("12,345")).toBeInTheDocument();
    expect(screen.getByText(/Proposición · doc-2/)).toBeInTheDocument();
  });

  it("calls a kind of document it has no name for a document, not its key", () => {
    render(
      <PetitionSidebar
        markers={[{ ...mockMarkers[0], documentType: "zoning_notice" }]}
        stats={mockStats}
        selectedMarker={null}
        onSelect={jest.fn()}
        loading={false}
      />,
    );
    expect(screen.getByText(/Document · doc-1/)).toBeInTheDocument();
    expect(screen.queryByText(/zoning_notice/)).toBeNull();
  });

  it("never reads a kind with a dot in it as a path into the catalog", () => {
    render(
      <PetitionSidebar
        markers={[{ ...mockMarkers[0], documentType: "stats.total" }]}
        stats={mockStats}
        selectedMarker={null}
        onSelect={jest.fn()}
        loading={false}
      />,
    );
    expect(screen.getByText(/Document · doc-1/)).toBeInTheDocument();
  });
});
