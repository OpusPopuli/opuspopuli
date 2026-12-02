/**
 * The location chip in the header (#1479): your county, with Change and
 * Clear; the way into "Where do you live?" when there isn't one.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { axe, toHaveNoViolations } from "jest-axe";
import "@/lib/i18n";
import { LocationChip } from "@/components/region/LocationChip";

expect.extend(toHaveNoViolations);

jest.mock("next/link", () => {
  const { forwardRef } = jest.requireActual("react");
  return forwardRef(function MockLink(
    { children, href, ...rest }: { children: React.ReactNode; href: string },
    ref: React.Ref<HTMLAnchorElement>,
  ) {
    return (
      <a ref={ref} href={href} {...rest}>
        {children}
      </a>
    );
  });
});

let mockState: {
  available: boolean;
  source: "account" | "device" | null;
  homeFips: string | null;
} = { available: true, source: "device", homeFips: null };
const mockClear = jest.fn();
jest.mock("@/components/region/JurisdictionsContext", () => ({
  useJurisdictions: () => ({ ...mockState, clearLocation: mockClear }),
}));
let mockHome: { fips: string; name: string } | null = null;
jest.mock("@/components/region/useHomeCounty", () => ({
  useHomeCounty: () => mockHome,
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockState = { available: true, source: "device", homeFips: null };
  mockHome = null;
});

const toggle = () =>
  screen.getByRole("button", { name: "Your county: Sonoma County" });

describe("LocationChip (#1479)", () => {
  it("renders nothing outside the region pages, or while sign-in is read", () => {
    mockState = { available: false, source: null, homeFips: null };
    const { container, rerender } = render(<LocationChip />);
    expect(container).toBeEmptyDOMElement();
    mockState = { available: true, source: null, homeFips: null };
    rerender(<LocationChip />);
    expect(container).toBeEmptyDOMElement();
  });

  it("invites a visitor with no county into the where-flow", () => {
    render(<LocationChip />);
    expect(
      screen.getByRole("link", { name: "Where do you live?" }),
    ).toHaveAttribute("href", "/region/where");
  });

  it("sends a signed-in reader with no address to their addresses", () => {
    mockState = { available: true, source: "account", homeFips: null };
    render(<LocationChip />);
    expect(
      screen.getByRole("link", { name: "Where do you live?" }),
    ).toHaveAttribute("href", "/settings/addresses");
  });

  it("names a visitor's county, with Change and Clear behind it", async () => {
    mockState = { available: true, source: "device", homeFips: "06097" };
    mockHome = { fips: "06097", name: "Sonoma County" };
    const { container } = render(<LocationChip />);
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    // The header's way back to your county (#1480).
    expect(
      screen.getByRole("link", { name: "Go to Sonoma County" }),
    ).toHaveAttribute("href", "/region/county/06097");
    expect(
      screen.getByRole("link", { name: "Change where you live" }),
    ).toHaveAttribute("href", "/region/where");
    expect(screen.getByText("Saved on this device only.")).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(screen.getByRole("button", { name: "Clear location" }));
    expect(mockClear).toHaveBeenCalled();
  });

  it("moves focus to the invitation after Clear, and says it was cleared", () => {
    mockState = { available: true, source: "device", homeFips: "06097" };
    mockHome = { fips: "06097", name: "Sonoma County" };
    const { rerender } = render(<LocationChip />);
    fireEvent.click(toggle());
    fireEvent.click(screen.getByRole("button", { name: "Clear location" }));
    mockState = { available: true, source: "device", homeFips: null };
    rerender(<LocationChip />);
    expect(
      screen.getByRole("link", { name: "Where do you live?" }),
    ).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent("Location cleared.");
  });

  it("offers a signed-in reader settings, and no Clear", () => {
    mockState = { available: true, source: "account", homeFips: "06097" };
    mockHome = { fips: "06097", name: "Sonoma County" };
    render(<LocationChip />);
    fireEvent.click(toggle());
    expect(
      screen.getByRole("link", { name: "Change it in settings" }),
    ).toHaveAttribute("href", "/settings/addresses");
    expect(
      screen.queryByRole("button", { name: "Clear location" }),
    ).not.toBeInTheDocument();
  });

  it("closes on Escape, returning focus to the chip", () => {
    mockState = { available: true, source: "device", homeFips: "06097" };
    mockHome = { fips: "06097", name: "Sonoma County" };
    render(<LocationChip />);
    fireEvent.click(toggle());
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(toggle()).toHaveFocus();
  });

  it("closes on a press outside it", () => {
    mockState = { available: true, source: "device", homeFips: "06097" };
    mockHome = { fips: "06097", name: "Sonoma County" };
    render(<LocationChip />);
    fireEvent.click(toggle());
    fireEvent.pointerDown(document.body);
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps its Escape from closing the phone menu around it", () => {
    mockState = { available: true, source: "device", homeFips: "06097" };
    mockHome = { fips: "06097", name: "Sonoma County" };
    const menuEscape = jest.fn();
    document.addEventListener("keydown", menuEscape);
    render(<LocationChip />);
    fireEvent.click(toggle());
    fireEvent.keyDown(document, { key: "Escape" });
    expect(menuEscape).not.toHaveBeenCalled();
    document.removeEventListener("keydown", menuEscape);
  });

  it("closes the phone menu when one of its links is followed", () => {
    const onNavigate = jest.fn();
    const { rerender } = render(<LocationChip onNavigate={onNavigate} />);
    fireEvent.click(screen.getByRole("link", { name: "Where do you live?" }));
    expect(onNavigate).toHaveBeenCalledTimes(1);

    mockState = { available: true, source: "device", homeFips: "06097" };
    mockHome = { fips: "06097", name: "Sonoma County" };
    rerender(<LocationChip onNavigate={onNavigate} />);
    fireEvent.click(toggle());
    fireEvent.click(
      screen.getByRole("link", { name: "Change where you live" }),
    );
    expect(onNavigate).toHaveBeenCalledTimes(2);
  });

  it("doesn't take focus for a clear from another tab after a county is set again", () => {
    mockState = { available: true, source: "device", homeFips: "06097" };
    mockHome = { fips: "06097", name: "Sonoma County" };
    const { rerender } = render(<LocationChip />);
    fireEvent.click(toggle());
    fireEvent.click(screen.getByRole("button", { name: "Clear location" }));
    mockState = { available: true, source: "device", homeFips: null };
    rerender(<LocationChip />);
    // Set again, then cleared elsewhere.
    mockState = { available: true, source: "device", homeFips: "06097" };
    rerender(<LocationChip />);
    (document.activeElement as HTMLElement | null)?.blur();
    mockState = { available: true, source: "device", homeFips: null };
    rerender(<LocationChip />);
    expect(
      screen.getByRole("link", { name: "Where do you live?" }),
    ).not.toHaveFocus();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("says 'Your county' while the county's name loads", () => {
    mockState = { available: true, source: "device", homeFips: "06097" };
    render(<LocationChip />);
    expect(
      screen.getByRole("button", { name: "Your county" }),
    ).toBeInTheDocument();
  });
});
