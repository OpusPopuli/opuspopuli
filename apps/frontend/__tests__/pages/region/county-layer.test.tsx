import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { useQuery } from "@apollo/client/react";
import { CountyLayerView as CountyLayerPage } from "@/app/region/county/CountyLayerView";
import {
  GET_MEETINGS,
  GET_REPRESENTATIVES,
  MY_COUNTY_SUPERVISORS,
} from "@/lib/graphql/region";
import { GET_COUNTY_THRESHOLDS } from "@/lib/graphql/counties";
import type { CountyShapes } from "@/lib/shapes";

jest.mock("@apollo/client/react", () => ({ useQuery: jest.fn() }));

// The browser's read of the published county drawing (#1498).
const mockCountyShapesFile = jest.fn();
jest.mock("@/lib/shapes/use-shape-file", () => ({
  useCountyShapesFile: (fips: string | undefined, skip: boolean) =>
    mockCountyShapesFile(fips, skip),
}));

// The viewed county lives in ?fips=; home always comes from the resolved
// jurisdiction, never from the URL.
let mockFips: string | null = null;
jest.mock("next/navigation", () => ({
  useSearchParams: () => ({ get: () => mockFips }),
}));
jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, vars?: Record<string, unknown>) =>
      vars ? `${key} ${JSON.stringify(vars)}` : key,
    i18n: { language: "en" },
  }),
}));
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
jest.mock("@/components/region/RegionPageHeader", () => ({
  RegionPageHeader: ({
    title,
    meta,
    control,
  }: {
    title?: string;
    meta?: React.ReactNode;
    control?: React.ReactNode;
  }) => (
    <>
      <h1>{title}</h1>
      <p>{meta}</p>
      {control}
    </>
  ),
}));

const COUNTY = {
  resolvedBy: "address",
  resolvedAt: "2026-09-01T00:00:00Z",
  jurisdiction: {
    id: "c",
    name: "Sonoma County",
    type: "COUNTY",
    level: "COUNTY",
    stateCode: "CA",
    fipsCode: "06097",
  },
};

// Signed in: the account path. Visitors (#1456) are in region-visitor.test.tsx.
let state = {
  jurisdictions: [COUNTY] as unknown[],
  loading: false,
  error: null,
  source: "account" as "account" | "device" | null,
};
jest.mock("@/components/region/JurisdictionsContext", () => ({
  useJurisdictions: () => state,
}));

const BOARD = [
  {
    id: "s1",
    name: "Rebecca Hermosillo",
    chamber: "Board of Supervisors",
    district: "1",
  },
  {
    id: "s2",
    name: "David Rabbitt",
    chamber: "Board of Supervisors",
    district: "2",
  },
  {
    id: "s3",
    name: "Chris Coursey",
    chamber: "Board of Supervisors",
    district: "3",
  },
  {
    id: "s4",
    name: "James Gore",
    chamber: "Board of Supervisors",
    district: "4",
  },
  {
    id: "sup-5",
    name: "Lynda Hopkins",
    chamber: "Board of Supervisors",
    district: "5",
  },
];

const board = (i: number) => ({
  id: `m${i}`,
  title: `Board meeting ${i}`,
  body: "Board of Supervisors",
  scheduledAt: "2026-09-01T00:00:00Z",
});
const assembly = (i: number) => ({
  id: `a${i}`,
  title: `Assembly meeting ${i}`,
  body: "Assembly",
  scheduledAt: "2026-09-08T00:00:00Z",
});

const drawn = (fips: string): CountyShapes => ({
  fips,
  viewBox: [0, 0, 1000, 800],
  outline: {
    jurisdictionId: "c",
    fipsCode: fips,
    name: "County",
    type: "COUNTY",
    path: "M0 0 9 0 9 9Z",
    insetPath: null,
    source: {
      name: "Counties 500K",
      url: "https://example.gov/counties",
      retrievedAt: "2026-11-27T00:00:00Z",
    },
  },
  districts: ["d4", "d5"].map((id) => ({
    jurisdictionId: id,
    fipsCode: null,
    name: id,
    type: "COUNTY_SUPERVISOR_DISTRICT",
    path: "M0 0 1 0 1 1Z",
    insetPath: null,
    source: {
      name: "Supervisorial districts",
      url: "https://example.gov/districts",
      retrievedAt: "2026-11-27T00:00:00Z",
    },
  })),
  inset: null,
  fit: { gapShare: 0.002, overlapShare: 0, bestEffort: false },
});

let browserShapes: CountyShapes | null = null;

/** Each browser read the page asked for, as { fips, skip }. */
const shapesCalls = () =>
  mockCountyShapesFile.mock.calls.map(([fips, skip]) => ({ fips, skip }));

function setup(
  meetings: unknown[],
  supervisors: unknown[] = [],
  roster: unknown[] = BOARD,
) {
  state = {
    jurisdictions: [COUNTY],
    loading: false,
    error: null,
    source: "account",
  };
  (useQuery as jest.Mock).mockImplementation((document: unknown) => {
    if (document === MY_COUNTY_SUPERVISORS)
      return {
        data: { myCountySupervisors: supervisors },
        loading: false,
        error: null,
      };
    if (document === GET_COUNTY_THRESHOLDS)
      return {
        data: {
          countyThresholds: [
            {
              fips: "06097",
              name: "Sonoma County",
              signaturesRequired: 19746,
              gubernatorialYear: 2022,
              sourceUrl: "https://sos.ca.gov/example",
            },
            {
              fips: "06055",
              name: "Napa County",
              signaturesRequired: 9000,
              gubernatorialYear: 2022,
              sourceUrl: "https://sos.ca.gov/example",
            },
          ],
        },
        loading: false,
        error: null,
      };
    if (document === GET_REPRESENTATIVES)
      return {
        data: {
          representatives: {
            items: roster,
            total: roster.length,
            hasMore: false,
          },
        },
        loading: false,
        error: null,
      };
    if (document === GET_MEETINGS)
      return {
        data: {
          meetings: { items: meetings, total: meetings.length, hasMore: false },
        },
        loading: false,
        error: null,
      };
    return { data: undefined, loading: false, error: null };
  });
}

describe("County layer page (#1195)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFips = null;
    browserShapes = null;
    mockCountyShapesFile.mockImplementation((_fips: unknown, skip: boolean) =>
      skip ? null : browserShapes,
    );
  });

  it("shows only board meetings, never legislative ones", () => {
    // The table has no jurisdiction column (#1139); Assembly rows sharing it
    // must not render as county business.
    setup([assembly(1), board(1), assembly(2), board(2)]);
    render(<CountyLayerPage />);
    expect(screen.getByText("Board meeting 1")).toBeInTheDocument();
    expect(screen.queryByText("Assembly meeting 1")).not.toBeInTheDocument();
  });

  it("finds board meetings even when legislative ones dominate the newest rows", () => {
    // The regression this probe size exists for: Assembly meetings cluster
    // at the top (11 of the newest 25 in production today), so a narrow
    // window emptied the section while hundreds of board meetings existed.
    const meetings = [
      ...Array.from({ length: 30 }, (_, i) => assembly(i)),
      board(99),
    ];
    setup(meetings);
    render(<CountyLayerPage />);
    expect(screen.getByText("Board meeting 99")).toBeInTheDocument();
  });

  it("distinguishes 'none in what we checked' from 'none exist'", () => {
    setup(Array.from({ length: 100 }, (_, i) => assembly(i)));
    render(<CountyLayerPage />);
    expect(
      screen.getByText("layer.county.noMeetingsInWindow"),
    ).toBeInTheDocument();
  });

  it("says none recorded when the corpus itself is short", () => {
    setup([assembly(1)]);
    render(<CountyLayerPage />);
    expect(screen.getByText("layer.county.noMeetings")).toBeInTheDocument();
  });

  it("matches the threshold on FIPS, not on name", () => {
    setup([board(1)]);
    render(<CountyLayerPage />);
    expect(screen.getByText("19,746")).toBeInTheDocument();
  });

  it("links the resolved supervisor to their profile", () => {
    setup(
      [board(1)],
      [
        {
          id: "sup-5",
          name: "Lynda Hopkins",
          chamber: "Board of Supervisors",
          district: "5",
        },
      ],
    );
    render(<CountyLayerPage />);
    const link = screen
      .getAllByRole("link")
      .find((l) => l.getAttribute("href") === "/region/representatives/sup-5");
    expect(link).toBeDefined();
  });

  it("counts seats from the whole board, not the reader's filtered slice", () => {
    // myCountySupervisors returns one supervisor once the district resolves
    // (#1136), so its length is not the size of the board.
    setup([board(1)], [BOARD[4]]);
    render(<CountyLayerPage />);
    expect(screen.getByText(/"count":5/)).toBeInTheDocument();
  });

  it("lists the other seats by surname, excluding the reader's own", () => {
    setup([board(1)], [BOARD[4]]);
    render(<CountyLayerPage />);
    const others = screen.getByText(/Hermosillo · Rabbitt · Coursey · Gore/);
    expect(others).toBeInTheDocument();
    expect(others.textContent).not.toContain("Hopkins");
  });

  it("keeps future meetings out of 'what the county did'", () => {
    // The feed is scheduledAt-descending, so upcoming meetings sit at its
    // head; rendering them as past activity reported meetings that had not
    // happened yet as things the county had already done.
    const future = {
      id: "future",
      title: "Upcoming board meeting",
      body: "Board of Supervisors",
      scheduledAt: "2099-01-01T00:00:00Z",
    };
    setup([future, board(1)]);
    render(<CountyLayerPage />);
    expect(
      screen.queryByText("Upcoming board meeting"),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Board meeting 1")).toBeInTheDocument();
  });

  it("surfaces the soonest upcoming meeting in the header", () => {
    const soon = {
      id: "soon",
      title: "Next board meeting",
      body: "Board of Supervisors",
      scheduledAt: "2099-01-01T00:00:00Z",
    };
    const later = {
      id: "later",
      title: "Later board meeting",
      body: "Board of Supervisors",
      scheduledAt: "2099-06-01T00:00:00Z",
    };
    setup([later, soon]);
    render(<CountyLayerPage />);
    expect(screen.getByText(/layer.county.nextMeeting/)).toBeInTheDocument();
  });

  it("keeps home from the resolved jurisdiction, not the URL (AC4)", () => {
    // Switching changes what is being read, never where the reader lives.
    mockFips = "06055";
    setup([board(1)], [BOARD[4]]);
    render(<CountyLayerPage />);
    // AC1 is "no state in which the page forgets where they live". While
    // visiting, the closed trigger names the county being READ — badging it
    // "Home" would be a lie about Napa — so home is carried by the notice,
    // and by the badge pinned to the top of the control's own list.
    expect(screen.getByText(/switcher.visiting/)).toBeInTheDocument();
    expect(screen.getAllByText(/Sonoma County/).length).toBeGreaterThan(0);
  });

  it("explains the visiting state rather than thinning out silently (AC2)", () => {
    mockFips = "06055";
    setup([board(1)], [BOARD[4]]);
    render(<CountyLayerPage />);
    // The seat section is built from the reader's own jurisdiction, so it
    // is not shown for somewhere they do not live — and the notice says so.
    expect(screen.getByText(/switcher.visiting/)).toBeInTheDocument();
    expect(
      screen.queryByText("layer.county.yourSeatSection"),
    ).not.toBeInTheDocument();
  });

  it("shows the home county in full when no fips is requested", () => {
    setup([board(1)], [BOARD[4]]);
    render(<CountyLayerPage />);
    expect(
      screen.getByText("layer.county.yourSeatSection"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/switcher.visiting/)).not.toBeInTheDocument();
  });

  it("says so when ?fips= names no real county (regression)", () => {
    // An unknown fips left name="" and the header only emits an <h1> when
    // it has a title, so the page rendered with no heading at all — under a
    // notice telling the reader they do not live there.
    mockFips = "99999";
    setup([board(1)], [BOARD[4]]);
    render(<CountyLayerPage />);
    expect(screen.getByText("switcher.unknown.title")).toBeInTheDocument();
    expect(screen.queryByText(/switcher.visiting/)).not.toBeInTheDocument();
  });

  it("offers the way back to the reader's own county", () => {
    mockFips = "99999";
    setup([board(1)], [BOARD[4]]);
    render(<CountyLayerPage />);
    expect(
      screen.getByRole("link", { name: /switcher.unknown.back/ }),
    ).toHaveAttribute("href", "/region/county");
  });

  describe("the county's shape (#1498)", () => {
    it("reads the home county's shape in the browser, filling the reader's district", () => {
      setup([board(1)], [BOARD[4]]);
      state.jurisdictions = [
        COUNTY,
        {
          ...COUNTY,
          jurisdiction: {
            ...COUNTY.jurisdiction,
            id: "d5",
            type: "COUNTY_SUPERVISOR_DISTRICT",
            fipsCode: "sup-5",
          },
        },
      ];
      browserShapes = drawn("06097");

      render(<CountyLayerPage />);

      expect(shapesCalls().at(-1)).toEqual({ fips: "06097", skip: false });
      const tones = [
        ...screen.getByTestId("shapes").querySelectorAll("path"),
      ].map((p) => p.dataset.tone);
      expect(tones).toEqual(["land", "district", "highlight"]);
    });

    it("draws the county the server read for the URL, without asking again", () => {
      mockFips = "06055";
      setup([board(1)]);

      render(<CountyLayerPage initialShapes={drawn("06055")} />);

      expect(shapesCalls().at(-1)).toMatchObject({ skip: true });
      // Visiting: no district of theirs to fill.
      const tones = [
        ...screen.getByTestId("shapes").querySelectorAll("path"),
      ].map((p) => p.dataset.tone);
      expect(tones).toEqual(["land", "district", "district"]);
    });

    it("draws the URL's county while the reader's location is still loading", () => {
      mockFips = "06055";
      setup([board(1)]);
      state = { ...state, jurisdictions: [], loading: true, source: null };

      render(<CountyLayerPage initialShapes={drawn("06055")} />);

      expect(screen.getByTestId("shapes")).toBeInTheDocument();
    });

    it("ignores a server read for a different county than the one shown", () => {
      setup([board(1)]);
      browserShapes = drawn("06097");

      render(<CountyLayerPage initialShapes={drawn("06055")} />);

      expect(shapesCalls().at(-1)).toEqual({ fips: "06097", skip: false });
    });

    it("never reads a ?fips= that isn't a county code", () => {
      mockFips = "abc";
      setup([board(1)], [BOARD[4]]);
      render(<CountyLayerPage />);
      expect(shapesCalls().every(({ skip }) => skip)).toBe(true);
    });

    it("draws nothing when the county has no shapes", () => {
      setup([board(1)]);
      render(<CountyLayerPage />);
      expect(screen.queryByTestId("shapes")).not.toBeInTheDocument();
    });
  });
});
