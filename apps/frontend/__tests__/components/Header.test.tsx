import { fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { Header } from "@/components/Header";

// HeaderSearch needs the app router + Apollo; it has its own suites
// (region-search.a11y.test.tsx, e2e/region-search.spec.ts). Header's
// tests cover Header's own links, so stub the widget out.
jest.mock("@/components/search/HeaderSearch", () => ({
  HeaderSearch: () => <div data-testid="header-search-stub" />,
}));
// The chip has its own tests; here only where it sits.
jest.mock("@/components/region/LocationChip", () => ({
  LocationChip: () => <div data-testid="location-chip-stub" />,
}));

// Mock auth context
const mockLogout = jest.fn();

const defaultAuthContext = {
  user: null,
  isAuthenticated: false,
  isLoading: false,
  tokens: null,
  login: jest.fn(),
  loginWithPasskey: jest.fn(),
  sendMagicLink: jest.fn(),
  register: jest.fn(),
  registerWithMagicLink: jest.fn(),
  verifyMagicLink: jest.fn(),
  registerPasskey: jest.fn(),
  logout: mockLogout,
  clearError: jest.fn(),
  error: null,
  supportsPasskeys: false,
  magicLinkSent: false,
  hasPlatformAuthenticator: false,
};

let mockAuthContextValue = { ...defaultAuthContext };

jest.mock("@/lib/auth-context", () => ({
  useAuth: () => mockAuthContextValue,
}));

// LanguageToggle (mounted by Header) depends on the i18n locale + toast
// providers and Apollo. The Header tests assert on nav/auth behavior, not
// on the language toggle — stub these dependencies so the component
// renders. Toast assertions live in LanguageToggle's own spec.
jest.mock("@/lib/i18n/context", () => ({
  useLocale: () => ({ locale: "en", setLocale: jest.fn() }),
}));

jest.mock("@/lib/toast", () => ({
  useToast: () => ({ showToast: jest.fn() }),
}));

// ThemeToggle (mounted by Header) needs the theme provider; stub it the same
// way as i18n/toast above. Theme behavior is covered by its own context.
jest.mock("@/lib/theme-context", () => ({
  useTheme: () => ({ theme: "light", setTheme: jest.fn(), toggle: jest.fn() }),
}));

jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock("@apollo/client/react", () => ({
  useMutation: () => [
    jest.fn().mockResolvedValue({ data: {} }),
    { loading: false },
  ],
}));

describe("Header", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAuthContextValue = { ...defaultAuthContext };
  });

  it("should render the brand name as a link to home", () => {
    render(<Header />);

    const brandLink = screen.getByRole("link", { name: "navigation.home" });
    expect(brandLink).toHaveAttribute("href", "/");
  });

  describe("when loading", () => {
    it("should show loading text", () => {
      mockAuthContextValue = { ...defaultAuthContext, isLoading: true };
      render(<Header />);

      expect(screen.getByText("navigation.loading")).toBeInTheDocument();
    });
  });

  it("carries the location chip, Search, EN/ES and the theme, in that order (#1480)", () => {
    render(<Header />);
    const nav = screen.getByRole("navigation", { name: "navigation.label" });
    const order = [
      screen.getByTestId("location-chip-stub"),
      screen.getByTestId("header-search-stub"),
      screen.getByRole("group", { name: /language/i }),
      screen.getByRole("button", { name: /theme/i }),
    ];
    for (const el of order) expect(nav).toContainElement(el);
    for (let i = 1; i < order.length; i += 1) {
      expect(
        order[i - 1].compareDocumentPosition(order[i]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  it("links no state-only destination: the State view and Search have them (Q12)", () => {
    render(<Header />);
    for (const href of [
      "/region/propositions",
      "/region/bills",
      "/region/legislative-committees",
      "/region/federal",
    ]) {
      expect(document.querySelector(`a[href="${href}"]`)).toBeNull();
    }
  });

  it("opens a phone menu with the same items", () => {
    render(<Header />);
    fireEvent.click(
      screen.getByRole("button", { name: "navigation.openMenu" }),
    );
    const menu = document.getElementById("mobile-menu") as HTMLElement;
    expect(menu).toContainElement(
      within(menu).getByTestId("location-chip-stub"),
    );
    expect(
      within(menu).getByRole("link", { name: "navigation.search" }),
    ).toHaveAttribute("href", "/region/search");
    expect(
      within(menu).getByRole("link", { name: "navigation.signIn" }),
    ).toHaveAttribute("href", "/login");
    expect(
      screen.getByRole("button", { name: "navigation.closeMenu" }),
    ).toHaveAttribute("aria-expanded", "true");
  });

  describe("when not authenticated", () => {
    it("offers an account alongside the record (#1456)", () => {
      render(<Header />);

      expect(screen.getByTestId("header-search-stub")).toBeInTheDocument();
      expect(
        screen.getAllByRole("link", { name: "navigation.signIn" })[0],
      ).toHaveAttribute("href", "/login");
      expect(
        screen.getAllByRole("link", { name: "navigation.createAccount" })[0],
      ).toHaveAttribute("href", "/register");
    });

    it("offers no account-only destination", () => {
      render(<Header />);

      for (const href of ["/me/briefing", "/settings"]) {
        expect(
          document.querySelector(`a[href="${href}"]`),
        ).not.toBeInTheDocument();
      }
    });

    it("should not show sign out button", () => {
      render(<Header />);

      expect(
        screen.queryByRole("button", { name: /sign out/i }),
      ).not.toBeInTheDocument();
    });
  });

  describe("when authenticated", () => {
    beforeEach(() => {
      mockAuthContextValue = {
        ...defaultAuthContext,
        isAuthenticated: true,
        user: { email: "test@example.com" },
      };
    });

    it("should show profile icon link to settings", () => {
      render(<Header />);

      expect(
        screen.getByRole("link", { name: "navigation.profileSettings" }),
      ).toHaveAttribute("href", "/settings");
    });

    it("links the reader's briefing, through translation", () => {
      render(<Header />);
      expect(
        screen.getByRole("link", { name: "navigation.briefing" }),
      ).toHaveAttribute("href", "/me/briefing");
    });

    it("should not show sign out button (moved to settings sidebar)", () => {
      render(<Header />);

      expect(
        screen.queryByRole("button", { name: /sign out/i }),
      ).not.toBeInTheDocument();
    });

    it("should not show sign in or get started links", () => {
      render(<Header />);

      expect(
        screen.queryByRole("link", { name: /sign in/i }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("link", { name: /get started/i }),
      ).not.toBeInTheDocument();
    });
  });
});
