import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import i18n from "@/lib/i18n";
import RepresentativeDetailPage from "@/app/region/representatives/[id]/page";

const mockRepresentative = {
  id: "rep-1",
  externalId: "ca-senate-5",
  name: "Jane Smith",
  chamber: "Senate",
  district: "5",
  party: "Democrat",
  photoUrl: "https://example.com/photo.jpg",
  contactInfo: {
    email: "jane@example.gov",
    website: "https://example.gov/jane",
    offices: [
      {
        name: "Capitol Office",
        address: "State Capitol, Room 100",
        phone: "555-1234",
      },
    ],
  },
  bio: "Jane Smith has served in the Senate since 2020. She chairs the Budget Committee.",
  createdAt: "2024-01-01T00:00:00Z",
  updatedAt: "2024-01-01T00:00:00Z",
};

jest.mock("next/navigation", () => ({
  // The region breadcrumb derives its trail from the pathname.
  usePathname: jest.fn(() => "/region"),
  useParams: () => ({ id: "rep-1" }),
}));
// Signed in unless a test says otherwise; the #1456 account prompt and the
// in-app contact form both depend on it.
let mockSignedIn = true;
jest.mock("@/lib/auth-context", () => ({
  useAuth: () => ({ isAuthenticated: mockSignedIn, isLoading: false }),
}));

let mockQueryResult: {
  data: { representative: typeof mockRepresentative | null } | undefined;
  loading: boolean;
  error: Error | undefined;
};

jest.mock("@apollo/client/react", () => ({
  useQuery: () => mockQueryResult,
}));

describe("RepresentativeDetailPage", () => {
  beforeEach(() => {
    mockQueryResult = {
      data: { representative: mockRepresentative },
      loading: false,
      error: undefined,
    };
  });

  describe("persistent header", () => {
    it("renders name as heading", () => {
      render(<RepresentativeDetailPage />);
      expect(
        screen.getByRole("heading", { name: "Jane Smith" }),
      ).toBeInTheDocument();
    });

    it("renders party, chamber, district", () => {
      render(<RepresentativeDetailPage />);
      expect(screen.getByText("Democrat")).toBeInTheDocument();
      expect(screen.getByText("Senate")).toBeInTheDocument();
      expect(screen.getByText("District 5")).toBeInTheDocument();
    });

    it("renders compact contact row: email + website + primary phone", () => {
      render(<RepresentativeDetailPage />);

      // Email chip
      expect(screen.getByText("jane@example.gov")).toBeInTheDocument();
      // Website chip (displayed as hostname only)
      expect(screen.getByText("example.gov/jane")).toBeInTheDocument();
      // Primary phone shows in the header chip (and also below in Offices on L1,
      // hence getAllByText rather than getByText)
      expect(screen.getAllByText("555-1234").length).toBeGreaterThanOrEqual(1);
    });

    it("renders Contact CTA button when email is available", () => {
      render(<RepresentativeDetailPage />);
      expect(
        screen.getByRole("button", { name: /Contact Jane/i }),
      ).toBeInTheDocument();
    });

    it("persists across all layers", async () => {
      const user = userEvent.setup();
      render(<RepresentativeDetailPage />);

      // Use the LayerNav dot (first match) to jump straight to each layer
      const jump = (label: RegExp) =>
        screen
          .getAllByRole("button", { name: label })
          .find((b) => b.closest('nav[aria-label="Information depth"]'))!;

      await user.click(jump(/What They'?ve Done/));
      expect(
        screen.getByRole("heading", { name: "Jane Smith" }),
      ).toBeInTheDocument();

      await user.click(jump(/How They Are Supported/));
      expect(
        screen.getByRole("heading", { name: "Jane Smith" }),
      ).toBeInTheDocument();
    });
  });

  describe("layer navigation", () => {
    it("renders all four layer dots with voter-centric labels", () => {
      render(<RepresentativeDetailPage />);
      expect(
        screen.getByRole("navigation", { name: /Information depth/i }),
      ).toBeInTheDocument();
      // Each layer label should exist as a button (at least once — CTA buttons
      // may duplicate the label intentionally for progressive navigation)
      expect(
        screen.getByRole("button", { name: "Who They Are" }),
      ).toBeInTheDocument();
      expect(
        screen.getAllByRole("button", { name: /^What They Care About$/ })
          .length,
      ).toBeGreaterThanOrEqual(1);
      expect(
        screen.getByRole("button", { name: /^What They'?ve Done$/ }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /^How They Are Supported$/ }),
      ).toBeInTheDocument();
    });

    it("defaults to Who They Are (layer 1) showing the bio", () => {
      render(<RepresentativeDetailPage />);
      expect(screen.getByText("Biography")).toBeInTheDocument();
      expect(
        screen.getByText(/Jane Smith has served in the Senate since 2020/),
      ).toBeInTheDocument();
      // Committees section not yet visible
      expect(
        screen.queryByText("Committee Assignments"),
      ).not.toBeInTheDocument();
    });

    it("Layer 1 shows office addresses under Where to Reach Them", () => {
      render(<RepresentativeDetailPage />);
      expect(screen.getByText("Where to Reach Them")).toBeInTheDocument();
      expect(screen.getByText("Capitol Office")).toBeInTheDocument();
      expect(screen.getByText("State Capitol, Room 100")).toBeInTheDocument();
    });

    it("advances to What They Care About (layer 2) via CTA", async () => {
      const user = userEvent.setup();
      mockQueryResult = {
        data: {
          representative: {
            ...mockRepresentative,
            committees: [{ name: "Budget", role: "Chair" }],
          },
        },
        loading: false,
        error: undefined,
      };

      render(<RepresentativeDetailPage />);

      // The CTA button and the nav dot both match; take the last one (content CTA)
      const buttons = screen.getAllByRole("button", {
        name: "What They Care About",
      });
      await user.click(buttons[buttons.length - 1]);

      expect(screen.getByText("Committee Assignments")).toBeInTheDocument();
    });

    it("advances to What They've Done (layer 3) via CTA", async () => {
      const user = userEvent.setup();
      render(<RepresentativeDetailPage />);

      await user.click(
        screen.getByRole("button", { name: "How They Are Supported" }),
      );
      // Use the LayerNav to jump back to L3 first
      await user.click(
        screen.getByRole("button", { name: /What They'?ve Done/ }),
      );

      // L3 now leads with the live activity feed (issue #665);
      // "Authored Bills" remains as a ComingSoon section.
      expect(screen.getByText("Recent activity")).toBeInTheDocument();
      expect(screen.getByText("Authored Bills")).toBeInTheDocument();
    });

    it("advances to How They Are Supported (layer 4) via CTA", async () => {
      const user = userEvent.setup();
      render(<RepresentativeDetailPage />);

      await user.click(
        screen.getByRole("button", { name: "How They Are Supported" }),
      );

      expect(screen.getByText("Campaign Finance")).toBeInTheDocument();
    });

    it("Back returns to Who They Are from later layers", async () => {
      const user = userEvent.setup();
      render(<RepresentativeDetailPage />);

      // Navigate to layer 3 via nav dot
      await user.click(
        screen.getByRole("button", { name: /What They'?ve Done/ }),
      );
      expect(screen.getByText("Authored Bills")).toBeInTheDocument();

      // Click Back (secondary LayerButton)
      await user.click(screen.getByRole("button", { name: "Back" }));
      expect(screen.getByText("Biography")).toBeInTheDocument();
    });

    it("Back to Summary returns to Who They Are from layer 4", async () => {
      const user = userEvent.setup();
      render(<RepresentativeDetailPage />);

      await user.click(
        screen.getByRole("button", { name: "How They Are Supported" }),
      );
      await user.click(screen.getByRole("button", { name: "Back to Summary" }));

      expect(screen.getByText("Biography")).toBeInTheDocument();
    });

    it("direct dot click jumps to any layer", async () => {
      const user = userEvent.setup();
      render(<RepresentativeDetailPage />);

      await user.click(
        screen.getByRole("button", { name: "How They Are Supported" }),
      );

      expect(screen.getByText("Campaign Finance")).toBeInTheDocument();
    });
  });

  describe("layer content", () => {
    it("labels an official bio as official text, never AI (#1450)", () => {
      mockQueryResult = {
        data: {
          representative: {
            ...mockRepresentative,
            bioSource: "scraped",
            bioProvenance: {
              kind: "SCRAPED",
              sourceUrl: "https://ad22.asmdc.org/biography",
            },
          } as unknown as typeof mockRepresentative,
        },
        loading: false,
        error: undefined,
      };

      render(<RepresentativeDetailPage />);

      expect(screen.getByText("Official text")).toBeInTheDocument();
      expect(
        screen.queryByText("AI-generated · may contain errors"),
      ).toBeNull();
      // No "our record" wording on official text.
      expect(screen.queryByText(/Our record of this member/)).toBeNull();
    });

    it("Who They Are shows AI-generated badge when bio is AI", () => {
      mockQueryResult = {
        data: {
          representative: {
            ...mockRepresentative,
            bioSource: "ai-generated",
          } as unknown as typeof mockRepresentative,
        },
        loading: false,
        error: undefined,
      };

      render(<RepresentativeDetailPage />);

      expect(
        screen.getByText("AI-generated · may contain errors"),
      ).toBeInTheDocument();
      expect(
        screen.getByText(/Generated from public record data/),
      ).toBeInTheDocument();
    });

    it("What They Care About shows committees grouped by leadership", async () => {
      const user = userEvent.setup();
      mockQueryResult = {
        data: {
          representative: {
            ...mockRepresentative,
            committees: [
              { name: "Budget", role: "Chair" },
              { name: "Education", role: "Member" },
            ],
          },
        },
        loading: false,
        error: undefined,
      };

      render(<RepresentativeDetailPage />);
      const buttons = screen.getAllByRole("button", {
        name: "What They Care About",
      });
      await user.click(buttons[buttons.length - 1]);

      expect(screen.getByText("Leadership")).toBeInTheDocument();
      expect(screen.getByText("Budget")).toBeInTheDocument();
      expect(screen.getByText("Chair")).toBeInTheDocument();
      expect(screen.getByText("Education")).toBeInTheDocument();
    });

    it("links a committee row to the committee detail page when legislativeCommitteeId is present", async () => {
      const user = userEvent.setup();
      mockQueryResult = {
        data: {
          representative: {
            ...mockRepresentative,
            committees: [
              {
                name: "Budget",
                role: "Chair",
                legislativeCommitteeId: "lc-budget",
              },
              // No id resolved → falls back to plain text (or external url
              // when present); make sure the resolved row uses the new link.
              { name: "Education", role: "Member" },
            ],
          },
        },
        loading: false,
        error: undefined,
      };

      render(<RepresentativeDetailPage />);
      const buttons = screen.getAllByRole("button", {
        name: "What They Care About",
      });
      await user.click(buttons[buttons.length - 1]);

      const budgetLink = screen
        .getAllByRole("link")
        .find((l) => l.textContent === "Budget");
      expect(budgetLink?.getAttribute("href")).toBe(
        "/region/legislative-committees/lc-budget",
      );

      // Education has no resolved id and no scrape url → renders as plain text.
      expect(screen.getByText("Education").tagName).toBe("SPAN");
    });

    it("What They Care About shows placeholder when no committees", async () => {
      const user = userEvent.setup();
      render(<RepresentativeDetailPage />);
      const buttons = screen.getAllByRole("button", {
        name: "What They Care About",
      });
      await user.click(buttons[buttons.length - 1]);

      expect(
        screen.getByText(/No committee assignments on file/),
      ).toBeInTheDocument();
    });
  });

  describe("source (#1561)", () => {
    const withSource = (sourceUrl: string | null) => {
      mockQueryResult = {
        data: {
          representative: {
            ...mockRepresentative,
            sourceUrl,
          } as typeof mockRepresentative,
        },
        loading: false,
        error: undefined,
      };
    };

    it("cites the page the member was read from, by its host", async () => {
      withSource("https://members.example.gov/senate/05");
      const user = userEvent.setup();
      render(<RepresentativeDetailPage />);

      expect(
        screen.getByRole("link", { name: "members.example.gov" }),
      ).toHaveAttribute("href", "https://members.example.gov/senate/05");

      await user.click(
        screen.getByRole("button", { name: /^How They Are Supported$/ }),
      );
      expect(
        screen.getByRole("link", { name: /Their official page/ }),
      ).toHaveAttribute("href", "https://members.example.gov/senate/05");
    });

    it("cites nothing for a member with no page on record", async () => {
      withSource(null);
      const user = userEvent.setup();
      render(<RepresentativeDetailPage />);

      expect(screen.queryByText("Source:")).not.toBeInTheDocument();
      await user.click(
        screen.getByRole("button", { name: /^How They Are Supported$/ }),
      );
      expect(
        screen.queryByRole("link", { name: /Their official page/ }),
      ).not.toBeInTheDocument();
    });
  });

  describe("not-found + breadcrumb", () => {
    it("shows not found when representative is null", () => {
      mockQueryResult = {
        data: { representative: null },
        loading: false,
        error: undefined,
      };

      render(<RepresentativeDetailPage />);

      expect(screen.getByText("Representative not found.")).toBeInTheDocument();
    });

    it("renders Representatives breadcrumb link", () => {
      render(<RepresentativeDetailPage />);
      expect(
        screen.getByRole("link", { name: "Representatives" }),
      ).toHaveAttribute("href", "/region/representatives");
    });
  });

  describe("signed out (#1456)", () => {
    beforeEach(() => {
      mockSignedIn = false;
      localStorage.clear();
    });
    afterEach(() => {
      mockSignedIn = true;
    });

    it("keeps the public email but drops the in-app contact form, which needs an account", () => {
      render(<RepresentativeDetailPage />);
      expect(screen.getByText("jane@example.gov")).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /Contact Jane/i }),
      ).not.toBeInTheDocument();
    });

    it("offers to follow the representative in a briefing", () => {
      render(<RepresentativeDetailPage />);
      expect(
        screen.getByRole("heading", { name: "Follow this representative" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("link", { name: "Create an account" }),
      ).toHaveAttribute("href", "/register");
    });
  });

  it("shows no account prompt to a signed-in reader", () => {
    render(<RepresentativeDetailPage />);
    expect(
      screen.queryByRole("heading", { name: "Follow this representative" }),
    ).not.toBeInTheDocument();
  });

  describe("a biography in paragraphs (#1617)", () => {
    it("shows each paragraph, with the page's subheadings emphasised", () => {
      mockQueryResult = {
        data: {
          representative: {
            ...mockRepresentative,
            bio: "Community Leadership\n\nShe chaired the farm trust.\n\nShe was elected in 2020.",
          },
        },
        loading: false,
        error: undefined,
      };
      render(<RepresentativeDetailPage />);

      expect(screen.getByText("Community Leadership")).toHaveClass(
        "font-semibold",
      );
      expect(screen.getByText("She chaired the farm trust.")).not.toHaveClass(
        "font-semibold",
      );
      expect(screen.getByText("She was elected in 2020.").tagName).toBe("P");
    });

    it("shows the page's list as a list, not as subheadings", () => {
      mockQueryResult = {
        data: {
          representative: {
            ...mockRepresentative,
            bio: "She brings:\n\n• Governmental transparency\n\n• Foresight\n\nShe farms.",
          },
        },
        loading: false,
        error: undefined,
      };
      render(<RepresentativeDetailPage />);

      const item = screen.getByText("Governmental transparency");
      expect(item.tagName).toBe("LI");
      expect(item).not.toHaveClass("font-semibold");
      expect(item.parentElement?.children).toHaveLength(2);
    });
  });

  describe("no biography (#1617, D7)", () => {
    const withoutBio = (over: Record<string, unknown> = {}) => {
      mockQueryResult = {
        data: {
          representative: {
            ...mockRepresentative,
            bio: undefined as unknown as string,
            sourceUrl: "https://board.example.gov/supervisors",
            ...over,
          },
        },
        loading: false,
        error: undefined,
      };
    };

    afterEach(async () => {
      await i18n.changeLanguage("en");
    });

    it("says there is none and links the member's own page", () => {
      withoutBio();
      render(<RepresentativeDetailPage />);
      expect(
        screen.getByText(/We have no biography of this member/),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("link", {
          name: "Read about them on their official page (example.gov)",
        }),
      ).toHaveAttribute("href", "https://example.gov/jane");
      // The card restated is not a biography, so it is not written as one.
      expect(
        screen.queryByText(/represents District 5 in the/),
      ).not.toBeInTheDocument();
    });

    it("links the roster when the member has no page of their own", () => {
      withoutBio({
        contactInfo: { ...mockRepresentative.contactInfo, website: undefined },
      });
      render(<RepresentativeDetailPage />);
      expect(
        screen.getByRole("link", {
          name: "Read about them on their official page (board.example.gov)",
        }),
      ).toHaveAttribute("href", "https://board.example.gov/supervisors");
    });

    it("says it in Spanish", async () => {
      withoutBio();
      await i18n.changeLanguage("es");
      render(<RepresentativeDetailPage />);
      expect(screen.getByText("Biografía")).toBeInTheDocument();
      expect(
        screen.getByText(/No tenemos una biografía de este miembro/),
      ).toBeInTheDocument();
    });
  });

  describe("when it was last synced (#1547)", () => {
    beforeEach(() => {
      mockQueryResult = {
        data: {
          representative: {
            ...mockRepresentative,
            sourceUrl: "https://senate.example.gov/jane",
          },
        },
        loading: false,
        error: undefined,
      };
    });

    afterEach(async () => {
      await i18n.changeLanguage("en");
    });

    it("says it in Spanish, on its own day west of UTC", async () => {
      await i18n.changeLanguage("es");
      render(<RepresentativeDetailPage />);
      expect(
        screen.getByText("Última sincronización: 1 de enero de 2024"),
      ).toBeInTheDocument();
    });

    it("says it in the reader's words on the support layer too", async () => {
      const user = userEvent.setup();
      render(<RepresentativeDetailPage />);
      await user.click(
        screen
          .getAllByRole("button", { name: /How They Are Supported/ })
          .find((b) => b.closest('nav[aria-label="Information depth"]'))!,
      );
      expect(screen.getByText("Last synced: Jan 1, 2024")).toBeInTheDocument();
    });
  });
});
