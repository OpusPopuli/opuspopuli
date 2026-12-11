import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CountyThreshold } from "@/lib/graphql/counties";
import { CountyHero } from "@/components/landing/CountyHero";

let authed = false;
let authLoading = false;
let reducedMotion = false;
let hydrated = true;
let queryResult: { data?: unknown; error?: Error } = {};
// The county figure a map mode reads (#1576), and which metrics were asked for.
let layerResult: { data?: unknown; error?: Error } = {};
const layerQueries: { metric: string; skip?: boolean }[] = [];
// What the browser's fallback read of the county outlines returns.
let browserShapes: unknown = null;
const shapeQueries: { skip?: boolean }[] = [];
const SHAPES = { viewBox: [0, 0, 1000, 1100], shapes: [] };

// The operator's landing county, as NEXT_PUBLIC_DEFAULT_COUNTY_FIPS would
// set it at build time (#1561); the fallback has its own test below.
let mockConfiguredCounty = "06097";
jest.mock("@/lib/region/default-county", () => {
  const actual = jest.requireActual("@/lib/region/default-county");
  return {
    ...actual,
    defaultCountyOf: (counties: { fips: string; name: string }[]) =>
      actual.defaultCountyOf(counties, mockConfiguredCounty),
  };
});

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    // Echo interpolations, so a test sees what reached the copy.
    t: (key: string, vars?: Record<string, unknown>) => {
      const shown = Object.entries(vars ?? {}).filter(([k]) => k !== "ns");
      const pairs = shown.map(([k, v]) => k + "=" + String(v)).join(",");
      return shown.length ? `${key}(${pairs})` : key;
    },
    i18n: { language: "en" },
  }),
  Trans: ({ i18nKey }: { i18nKey: string }) => <span>{i18nKey}</span>,
}));

jest.mock("@apollo/client/react", () => ({
  // useFreshQuery reads back what the device holds when a refresh fails.
  useApolloClient: () => ({ readQuery: () => null }),
  useQuery: (
    query: { definitions: { name?: { value: string } }[] },
    options?: { variables?: { metric: string }; skip?: boolean },
  ) => {
    if (query.definitions[0]?.name?.value !== "GetCountyStatisticLayer") {
      return queryResult;
    }
    layerQueries.push({
      metric: options?.variables?.metric ?? "",
      skip: options?.skip,
    });
    return options?.skip ? {} : layerResult;
  },
}));

// The browser's read of the published outlines (#1498).
jest.mock("@/lib/shapes/use-shape-file", () => ({
  useRegionShapesFile: (_type: string, skip: boolean) => {
    shapeQueries.push({ skip });
    return skip ? null : browserShapes;
  },
}));

jest.mock("@/lib/auth-context", () => ({
  useAuth: () => ({ isAuthenticated: authed, isLoading: authLoading }),
}));

jest.mock("@/lib/hooks", () => ({
  usePrefersReducedMotion: () => reducedMotion,
  // True unless a spec is asserting the server's (pre-hydration) tree.
  useHydrated: () => hydrated,
}));

// Stand in for the map with the two things the hero actually drives: which county is highlighted, and the
// callbacks that change it.
jest.mock("@/components/landing/CountyMap", () => ({
  CountyMap: ({
    counties,
    layer,
    selectedFips,
    onHover,
  }: {
    counties: unknown[];
    layer: { values: Map<string, number>; scale: string };
    selectedFips: string;
    onHover: (f: string | null) => void;
  }) => (
    <div>
      <span data-testid="layer">
        {layer.scale}:{Array.from(layer.values.keys()).join(",")}
      </span>
      <span data-testid="highlighted">{selectedFips}</span>
      <span data-testid="shaded">{counties.length}</span>
      <button type="button" onClick={() => onHover("06001")}>
        hover alameda
      </button>
      <button type="button" onClick={() => onHover(null)}>
        leave
      </button>
    </div>
  ),
}));

function county(fips: string, name: string): CountyThreshold {
  return {
    fips,
    name,
    gubernatorialVotes: 1000,
    gubernatorialYear: 2022,
    registeredVoters: 2000,
    population: 3000,
    signaturesRequired: 100,
    shareOfRegistered: 0.05,
    rank: 1,
    cheapestNeighbor: null,
    sourceUrl: "https://example.invalid/sov.xlsx",
    retrievedAt: "2026-09-03T00:00:00.000Z",
  };
}

const COUNTIES = [
  county("06097", "Sonoma County"),
  county("06075", "San Francisco County"),
  county("06001", "Alameda County"),
];

beforeEach(() => {
  authed = false;
  authLoading = false;
  reducedMotion = false;
  hydrated = true;
  queryResult = { data: { countyThresholds: COUNTIES } };
  layerResult = { data: { countyStatisticLayer: TURNOUT } };
  layerQueries.length = 0;
  browserShapes = SHAPES;
  shapeQueries.length = 0;
});

/** Turnout for two of the three counties, as the region loads it (#1576). */
const TURNOUT = {
  metric: "turnout_registered",
  unit: "percent",
  vintage: "June 2, 2026 primary",
  asOf: "2026-06-02",
  stateValue: null,
  sourceName: "Example Secretary of State",
  sourceUrl: "https://sos.example.gov/sov.xlsx",
  retrievedAt: "2026-12-01T00:00:00.000Z",
  counties: [
    { fips: "06097", value: 45.4, marginOfError: null },
    { fips: "06001", value: 51.2, marginOfError: null },
  ],
};

/** A region's county rule, as the landing page reads it on the server. */
const RULES = {
  county: {
    citation: "Example Elections Code §100",
    url: "https://law.example.gov/100",
    share: 0.1,
    specialElectionShare: 0.2,
    denominator: "GOVERNOR_VOTES" as const,
    year: 2022,
  },
  statewide: null,
};

describe("CountyHero — the rule (#1559)", () => {
  it("cites the region's law and states its share", () => {
    render(<CountyHero rules={RULES} />);

    expect(screen.getByText("Example Elections Code §100")).toBeInTheDocument();
    expect(
      screen.getByText(
        "counties.intro(citation=Example Elections Code §100,share=10%,denominator=initiative.denominator.governor_votes)",
      ),
    ).toBeInTheDocument();
  });

  it("names no law and no share without a rule", () => {
    render(<CountyHero />);

    expect(screen.getByText("counties.introPlain")).toBeInTheDocument();
    expect(screen.queryByText(/§/)).toBeNull();
  });
});

describe("CountyHero", () => {
  it("opens on the region's first county by name, with none configured (#1561)", () => {
    mockConfiguredCounty = "";
    try {
      render(<CountyHero />);
      const first = [...COUNTIES].sort((a, b) =>
        a.name.localeCompare(b.name),
      )[0];
      expect(screen.getByTestId("highlighted")).toHaveTextContent(first.fips);
    } finally {
      mockConfiguredCounty = "06097";
    }
  });

  it("opens on the operator's county", () => {
    render(<CountyHero />);
    expect(screen.getByTestId("highlighted")).toHaveTextContent("06097");
    expect(screen.getByRole("complementary")).toHaveAccessibleName(
      "Sonoma County",
    );
  });

  it("keeps the headline and the way in when the query fails", () => {
    // The region service being down must not cost the page its headline or its
    // way in. An empty map would read as "no counties qualify", so that half
    // is dropped instead.
    queryResult = { error: new Error("boom") };
    render(<CountyHero />);

    expect(
      screen.getByRole("heading", { level: 1, name: "counties.heading" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "counties.cta.explore" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("highlighted")).toBeNull();
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  it("draws the outlines unshaded, without the ledger, while the counties load (#1111)", () => {
    queryResult = {};
    render(<CountyHero shapes={SHAPES} />);

    expect(
      screen.getByRole("heading", { level: 1, name: "counties.heading" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("shaded")).toHaveTextContent("0");
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  it("draws the server's tree unshaded even with counties cached in the browser", () => {
    // Apollo restores counties from IndexedDB before hydration; shading them
    // on the first render would not match the server's HTML.
    hydrated = false;
    render(<CountyHero shapes={SHAPES} />);

    expect(screen.getByTestId("shaded")).toHaveTextContent("0");
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
  });

  it("shades the map once hydrated with counties", () => {
    render(<CountyHero shapes={SHAPES} />);
    expect(screen.getByTestId("shaded")).toHaveTextContent("3");
  });

  it("sends a signed-out reader to explore, with the briefing behind sign-up (#1456)", () => {
    render(<CountyHero />);
    expect(
      screen.getByRole("link", { name: "counties.cta.explore" }),
    ).toHaveAttribute("href", "/region");
    expect(
      screen.getByRole("link", { name: "counties.cta.getBriefing" }),
    ).toHaveAttribute("href", "/register");
    expect(
      screen.getByRole("link", { name: "counties.cta.signIn" }),
    ).toHaveAttribute("href", "/login");
  });

  it("shows neither call to action until the session resolves", () => {
    // isAuthenticated is false while the session loads, so rendering straight
    // through would offer a signed-in reader an account and then swap it.
    authLoading = true;
    render(<CountyHero />);
    expect(
      screen.queryByRole("link", { name: "counties.cta.explore" }),
    ).toBeNull();
    expect(
      screen.queryByRole("link", { name: "counties.cta.briefing" }),
    ).toBeNull();
  });

  it("sends a signed-in reader to their briefing instead", () => {
    authed = true;
    render(<CountyHero />);
    expect(
      screen.getByRole("link", { name: "counties.cta.briefing" }),
    ).toHaveAttribute("href", "/me/briefing");
    // Explore is for everyone; only the sign-up offer goes away.
    expect(
      screen.getByRole("link", { name: "counties.cta.explore" }),
    ).toHaveAttribute("href", "/region");
    expect(
      screen.queryByRole("link", { name: "counties.cta.getBriefing" }),
    ).toBeNull();
  });

  describe("the tour", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    const advance = (ms: number) =>
      act(() => {
        jest.advanceTimersByTime(ms);
      });

    it("moves to another county on its own", () => {
      // The route is rotated to open on the county already shown, so the first
      // hop is always somewhere new. Without that this assertion would flake
      // whenever the shuffle put Sonoma second.
      render(<CountyHero />);
      advance(5000);
      expect(screen.getByTestId("highlighted")).not.toHaveTextContent("06097");
    });

    it("never re-shows the county it just left", () => {
      render(<CountyHero />);
      const seen = new Set<string>();
      for (let i = 0; i < COUNTIES.length; i++) {
        advance(5000);
        seen.add(screen.getByTestId("highlighted").textContent ?? "");
      }
      // A full lap covers every county exactly once, including the one it
      // started on, which is what makes the cycle a tour and not a shuffle.
      expect(seen.size).toBe(COUNTIES.length);
    });

    it("does not tour while the session is still resolving", () => {
      authLoading = true;
      render(<CountyHero />);
      const before = screen.getByTestId("highlighted").textContent;
      advance(20000);
      expect(screen.getByTestId("highlighted").textContent).toBe(before);
    });

    it("never tours for a signed-in reader, who has a county of their own", () => {
      authed = true;
      render(<CountyHero />);
      const before = screen.getByTestId("highlighted").textContent;
      advance(20000);
      expect(screen.getByTestId("highlighted").textContent).toBe(before);
    });

    it("does not tour under prefers-reduced-motion", () => {
      reducedMotion = true;
      render(<CountyHero />);
      const before = screen.getByTestId("highlighted").textContent;
      advance(20000);
      expect(screen.getByTestId("highlighted").textContent).toBe(before);
    });

    it("stops for good once the reader picks a county", async () => {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      // A county is picked from the ledger now (its cheapest neighbour); a
      // click on the map opens the county's own page instead.
      queryResult = {
        data: {
          countyThresholds: COUNTIES.map((c) =>
            c.fips === "06097"
              ? {
                  ...c,
                  cheapestNeighbor: {
                    fips: "06075",
                    name: "San Francisco County",
                    signaturesRequired: 100,
                  },
                }
              : c,
          ),
        },
      };
      render(<CountyHero />);

      await user.click(
        screen.getByRole("button", { name: /San Francisco County/ }),
      );
      expect(screen.getByTestId("highlighted")).toHaveTextContent("06075");

      advance(20000);
      expect(screen.getByTestId("highlighted")).toHaveTextContent("06075");
    });

    it("previews the hovered county without losing the chosen one", async () => {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      // A county is picked from the ledger now (its cheapest neighbour); a
      // click on the map opens the county's own page instead.
      queryResult = {
        data: {
          countyThresholds: COUNTIES.map((c) =>
            c.fips === "06097"
              ? {
                  ...c,
                  cheapestNeighbor: {
                    fips: "06075",
                    name: "San Francisco County",
                    signaturesRequired: 100,
                  },
                }
              : c,
          ),
        },
      };
      render(<CountyHero />);

      await user.click(
        screen.getByRole("button", { name: /San Francisco County/ }),
      );
      await user.click(screen.getByRole("button", { name: "hover alameda" }));
      expect(screen.getByRole("complementary")).toHaveAccessibleName(
        "Alameda County",
      );

      await user.click(screen.getByRole("button", { name: "leave" }));
      expect(screen.getByRole("complementary")).toHaveAccessibleName(
        "San Francisco County",
      );
    });

    it("holds still while the pointer is over the map", async () => {
      // Nothing should move the figure out from under someone reading it.
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      render(<CountyHero />);

      await user.click(screen.getByRole("button", { name: "hover alameda" }));
      advance(20000);
      expect(screen.getByRole("complementary")).toHaveAccessibleName(
        "Alameda County",
      );
    });
  });

  describe("the county outlines (#1498)", () => {
    it("draws the outlines the server read, without asking again", () => {
      browserShapes = null;
      render(<CountyHero shapes={SHAPES} />);
      expect(screen.getByTestId("highlighted")).toBeInTheDocument();
      expect(shapeQueries.at(-1)?.skip).toBe(true);
    });

    it("reads them in the browser when the server could not", () => {
      render(<CountyHero shapes={null} />);
      expect(shapeQueries.at(-1)?.skip).toBe(false);
      expect(screen.getByTestId("highlighted")).toBeInTheDocument();
    });

    it("keeps the ledger without a map when no outlines are available", () => {
      browserShapes = null;
      render(<CountyHero />);
      expect(screen.queryByTestId("highlighted")).toBeNull();
      expect(screen.getByRole("complementary")).toHaveAccessibleName(
        "Sonoma County",
      );
    });
  });
});

describe("CountyHero — a county figure on the map (#1576)", () => {
  const choose = (name: string) =>
    userEvent.click(screen.getByRole("radio", { name }));

  it("reads no county figure until one is chosen", () => {
    render(<CountyHero />);
    expect(layerQueries.every((q) => q.skip)).toBe(true);
    expect(screen.getByTestId("layer")).toHaveTextContent(
      "linear:06097,06075,06001",
    );
  });

  it("shades by the figure, and says what it is, when, and from where", async () => {
    render(<CountyHero />);
    await choose("counties.modes.turnout");

    expect(layerQueries.at(-1)).toEqual({
      metric: "turnout_registered",
      skip: false,
    });
    expect(screen.getByTestId("layer")).toHaveTextContent("linear:06097,06001");
    const caption = screen.getByTestId("map-layer-caption");
    expect(caption).toHaveTextContent("counties.modes.turnoutHint");
    expect(caption).toHaveTextContent(
      "counties.layers.vintage(vintage=June 2, 2026 primary)",
    );
    expect(
      screen.getByRole("link", { name: /Example Secretary of State/ }),
    ).toHaveAttribute("href", "https://sos.example.gov/sov.xlsx");
    expect(
      screen.getByText("counties.modes.rampHighFigure"),
    ).toBeInTheDocument();
  });

  it("gives the panel's county its figure as a number", async () => {
    render(<CountyHero />);
    await choose("counties.modes.turnout");

    const figure = screen.getByTestId("rail-map-figure");
    expect(figure).toHaveTextContent("counties.layers.turnout");
    expect(figure).toHaveTextContent("June 2, 2026 primary");
    expect(figure).toHaveTextContent("45.4%");
  });

  it("says a county without the figure has none, rather than a zero", async () => {
    render(<CountyHero />);
    await choose("counties.modes.turnout");
    await userEvent.click(
      screen.getByRole("button", { name: "hover alameda" }),
    );
    expect(screen.getByTestId("rail-map-figure")).toHaveTextContent("51.2%");

    layerResult = {
      data: {
        countyStatisticLayer: {
          ...TURNOUT,
          metric: "spending_per_resident",
          counties: [TURNOUT.counties[1]],
        },
      },
    };
    await choose("counties.modes.spending");
    await userEvent.click(screen.getByRole("button", { name: "leave" }));
    expect(screen.getByTestId("rail-map-figure")).toHaveTextContent(
      "counties.layers.noFigure",
    );
  });

  it("shades spending by order", async () => {
    render(<CountyHero />);
    await choose("counties.modes.spending");
    expect(layerQueries.at(-1)?.metric).toBe("spending_per_resident");
    expect(screen.getByTestId("layer")).toHaveTextContent(/^rank:/);
  });

  it("says the figure couldn't be loaded, and shades nothing, when the read fails", async () => {
    layerResult = { error: new Error("down") };
    render(<CountyHero />);
    await choose("counties.modes.unincorporated");

    expect(screen.getByTestId("map-layer-caption")).toHaveTextContent(
      "counties.layers.failed",
    );
    expect(screen.getByTestId("layer")).toHaveTextContent(/^linear:$/);
    expect(screen.queryByTestId("rail-map-figure")).toBeNull();
  });

  it("names a source that isn't https without linking it", async () => {
    layerResult = {
      data: {
        countyStatisticLayer: { ...TURNOUT, sourceUrl: "javascript:alert(1)" },
      },
    };
    render(<CountyHero />);
    await choose("counties.modes.turnout");
    expect(screen.getByTestId("map-layer-caption")).toHaveTextContent(
      "Example Secretary of State",
    );
    expect(
      screen.queryByRole("link", { name: /Example Secretary of State/ }),
    ).toBeNull();
  });

  it("never labels one figure with another's name while it loads", async () => {
    render(<CountyHero />);
    // Still holding turnout's answer when spending is chosen.
    await choose("counties.modes.spending");
    expect(screen.getByTestId("layer")).toHaveTextContent(/^rank:$/);
    expect(screen.queryByTestId("rail-map-figure")).toBeNull();
  });
});
