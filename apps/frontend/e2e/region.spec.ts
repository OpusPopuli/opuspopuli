import { test, expect } from "@playwright/test";
import { checkAccessibility } from "./utils/test-helpers";

// Mock data for region tests
const mockRegionInfo = {
  id: "test-region",
  name: "Test Region",
  description: "A test region for civic data",
  timezone: "America/Los_Angeles",
  dataSourceUrls: ["https://example.com/data"],
  supportedDataTypes: [
    "PROPOSITIONS",
    "MEETINGS",
    "REPRESENTATIVES",
    "CAMPAIGN_FINANCE",
  ],
};

const mockPropositions = {
  items: [
    {
      id: "1",
      externalId: "prop-1",
      title: "Proposition 1: Test Measure",
      summary: "This is a test proposition summary.",
      status: "PENDING",
      electionDate: "2024-11-05T00:00:00Z",
      sourceUrl: "https://example.com/prop-1",
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-01T00:00:00Z",
    },
    {
      id: "2",
      externalId: "prop-2",
      title: "Proposition 2: Passed Measure",
      summary: "This proposition passed.",
      status: "PASSED",
      electionDate: "2024-03-05T00:00:00Z",
      sourceUrl: null,
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-01T00:00:00Z",
    },
  ],
  total: 2,
  hasMore: false,
};

const mockMeetings = {
  items: [
    {
      id: "1",
      externalId: "meeting-1",
      title: "City Council Regular Meeting",
      body: "City Council",
      scheduledAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      location: "City Hall, Room 201",
      agendaUrl: "https://example.com/agenda",
      videoUrl: "https://example.com/video",
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-01T00:00:00Z",
    },
    {
      id: "2",
      externalId: "meeting-2",
      title: "Planning Commission Hearing",
      body: "Planning Commission",
      scheduledAt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString(),
      location: "City Hall, Room 305",
      agendaUrl: "https://example.com/agenda-2",
      videoUrl: null,
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-01T00:00:00Z",
    },
  ],
  total: 2,
  hasMore: false,
};

const mockRepresentatives = {
  items: [
    {
      id: "1",
      externalId: "rep-1",
      name: "Jane Smith",
      chamber: "Senate",
      district: "5",
      party: "Democrat",
      photoUrl: "https://example.com/photo1.jpg",
      contactInfo: {
        email: "jane.smith@example.gov",
        website: "https://example.com/janesmith",
        offices: [
          {
            name: "Capitol Office",
            address: "State Capitol, Room 100",
            phone: "555-1234",
          },
        ],
      },
      committees: [
        {
          name: "Judiciary",
          role: "Chair",
          url: "https://judiciary.example.gov",
        },
        {
          name: "Budget",
          role: "Member",
          url: "https://budget.example.gov",
        },
      ],
      bio: "Jane Smith has served in the Senate since 2020.",
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-01T00:00:00Z",
    },
    {
      id: "2",
      externalId: "rep-2",
      name: "John Doe",
      chamber: "Assembly",
      district: "12",
      party: "Republican",
      photoUrl: null,
      contactInfo: {
        email: "john.doe@example.gov",
        offices: [{ name: "Capitol Office", phone: "555-5678" }],
      },
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-01T00:00:00Z",
    },
  ],
  total: 2,
  hasMore: false,
};

const mockCommittees = {
  items: [
    {
      id: "1",
      externalId: "comm-1",
      name: "Citizens for Progress",
      type: "pac",
      candidateName: null,
      candidateOffice: null,
      propositionId: null,
      party: null,
      status: "active",
      sourceSystem: "cal_access",
      sourceUrl: "https://example.com/comm-1",
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-01T00:00:00Z",
    },
    {
      id: "2",
      externalId: "comm-2",
      name: "Smith for Governor",
      type: "candidate",
      candidateName: "Jane Smith",
      candidateOffice: "Governor",
      propositionId: null,
      party: "Democrat",
      status: "terminated",
      sourceSystem: "fec",
      sourceUrl: null,
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-01T00:00:00Z",
    },
  ],
  total: 2,
  hasMore: false,
};

const mockContributions = {
  items: [
    {
      id: "1",
      externalId: "contrib-1",
      committeeId: "comm-1",
      donorName: "Jane Doe",
      donorType: "individual",
      amount: 500.5,
      date: "2024-06-15T00:00:00Z",
      sourceSystem: "cal_access",
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-01T00:00:00Z",
    },
    {
      id: "2",
      externalId: "contrib-2",
      committeeId: "comm-2",
      donorName: "ACME Corp PAC",
      donorType: "committee",
      amount: 10000,
      date: "2024-07-20T00:00:00Z",
      sourceSystem: "fec",
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-01T00:00:00Z",
    },
  ],
  total: 2,
  hasMore: false,
};

const mockExpenditures = {
  items: [
    {
      id: "1",
      externalId: "exp-1",
      committeeId: "comm-1",
      payeeName: "Ad Agency Inc",
      amount: 15000,
      date: "2024-08-01T00:00:00Z",
      purposeDescription: "Television advertising",
      supportOrOppose: "support",
      sourceSystem: "cal_access",
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-01T00:00:00Z",
    },
    {
      id: "2",
      externalId: "exp-2",
      committeeId: "comm-2",
      payeeName: "Consulting Group LLC",
      amount: 5000,
      date: "2024-09-15T00:00:00Z",
      purposeDescription: null,
      supportOrOppose: "oppose",
      sourceSystem: "fec",
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-01T00:00:00Z",
    },
  ],
  total: 2,
  hasMore: false,
};

const mockIndependentExpenditures = {
  items: [
    {
      id: "1",
      externalId: "ie-1",
      committeeId: "comm-1",
      committeeName: "Super PAC for Justice",
      candidateName: "Jane Smith",
      propositionTitle: null,
      supportOrOppose: "support",
      amount: 50000,
      date: "2024-10-01T00:00:00Z",
      sourceSystem: "cal_access",
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-01T00:00:00Z",
    },
    {
      id: "2",
      externalId: "ie-2",
      committeeId: "comm-2",
      committeeName: "Citizens Against Prop X",
      candidateName: null,
      propositionTitle: "Proposition X",
      supportOrOppose: "oppose",
      amount: 25000,
      date: "2024-10-15T00:00:00Z",
      sourceSystem: "fec",
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-01T00:00:00Z",
    },
  ],
  total: 2,
  hasMore: false,
};

const mockBill = {
  id: "bill-ab1897",
  externalId: "20252026AB1897",
  billNumber: "AB 1897",
  sessionYear: "2025-2026",
  measureTypeCode: "AB",
  title: "Test bill — placeholder text used by the History-tab e2e",
  subject: "Testing",
  status: "In committee",
  currentStageId: "policy-committee",
  lastAction: "From committee chair, with author's amendments",
  lastActionDate: "2026-05-13T00:00:00Z",
  fiscalImpact: null,
  fullTextUrl: null,
  authorId: null,
  authorName: "Jane Smith",
  sourceUrl:
    "https://leginfo.legislature.ca.gov/faces/billNavClient.xhtml?bill_id=ab1897",
  extractedAt: "2026-05-14T00:00:00Z",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-05-14T00:00:00Z",
  votes: [
    {
      id: "v-1",
      representativeName: "Aguiar-Curry, Cecilia",
      representativeId: null,
      chamber: "Assembly",
      voteDate: "2026-04-28T00:00:00Z",
      position: "yes",
      motionText: "Do pass",
      sourceUrl:
        "https://leginfo.legislature.ca.gov/faces/billNavClient.xhtml?bill_id=ab1897",
    },
  ],
  coAuthors: [],
};

const mockBillActivity = {
  items: [
    {
      id: "la-1",
      externalId: "california-meetings-2026-04-28-0042",
      body: "Assembly",
      date: "2026-04-28T00:00:00Z",
      actionType: "committee_report",
      position: null,
      text: "AB 1897: Do pass.",
      passageStart: 12347,
      passageEnd: 12521,
      rawSubject: "AB 1897",
      representativeId: null,
      propositionId: null,
      billId: "bill-ab1897",
      committeeId: null,
      minutesId: "min-1",
      minutesExternalId: "california-meetings-2026-04-28",
    },
  ],
  total: 1,
  hasMore: false,
};

// Lookup by GraphQL operationName for the queries that have an explicit
// `query Foo` declaration in the frontend (Apollo sets operationName).
const OPERATION_RESPONSES: Record<string, () => unknown> = {
  GetRepresentative: () => ({ representative: mockRepresentatives.items[0] }),
  GetBill: () => ({ bill: mockBill }),
  GetBillActivity: () => ({ billActivity: mockBillActivity }),
};

// Fallback dispatch table for inline / anonymous queries — first matching
// predicate wins. Order matters: more-specific predicates come first.
const mockJurisdictions = [
  {
    resolvedBy: "address",
    resolvedAt: "2026-09-01T00:00:00Z",
    jurisdiction: {
      id: "county-1",
      fipsCode: "06097",
      ocdId: null,
      name: "Sonoma County",
      type: "COUNTY",
      level: "COUNTY",
      stateCode: "CA",
      parent: null,
    },
  },
  {
    resolvedBy: "address",
    resolvedAt: "2026-09-01T00:00:00Z",
    jurisdiction: {
      id: "cd-4",
      fipsCode: null,
      ocdId: null,
      name: "Congressional District 4",
      type: "CONGRESSIONAL_DISTRICT",
      level: "FEDERAL",
      stateCode: "CA",
      parent: null,
    },
  },
  {
    resolvedBy: "address",
    resolvedAt: "2026-09-01T00:00:00Z",
    jurisdiction: {
      id: "ad-2",
      fipsCode: null,
      ocdId: null,
      name: "California State Assembly District 2",
      type: "STATE_ASSEMBLY_DISTRICT",
      level: "STATE",
      stateCode: "CA",
      // No STATE row is ever linked to a user — resolution is
      // point-in-polygon and no statewide boundary is loaded — so the
      // state card is derived from this parent.
      parent: { id: "ca", name: "California", type: "STATE", level: "STATE" },
    },
  },
];

const mockCountyThresholds = [
  {
    fips: "06097",
    name: "Sonoma County",
    gubernatorialVotes: 401196,
    gubernatorialYear: 2022,
    registeredVoters: 300000,
    population: 480000,
    populationSource: "https://census.example/co-est2024.csv",
    populationAsOf: "2024-07-01T00:00:00.000Z",
    signaturesRequired: 40120,
    shareOfRegistered: 0.13,
    rank: 41,
    cheapestNeighbor: null,
    sourceUrl: "https://sos.ca.gov/example",
    retrievedAt: "2026-09-03T00:00:00Z",
  },
];

const mockSupervisors = [
  {
    id: "sup-5",
    name: "Lynda Hopkins",
    chamber: "Board of Supervisors",
    district: "5",
    party: null,
    photoUrl: null,
  },
];

/** Sonoma's board by its code (#1481), with district lines loaded. */
const mockCountyBoard = {
  fips: "06097",
  loaded: true,
  seatCount: 5,
  districtLinesLoaded: true,
  members: ["1", "2", "3", "4", "5"].map((district) => ({
    id: `sup-${district}`,
    name: district === "5" ? "Lynda Hopkins" : `Supervisor ${district}`,
    district,
    party: null,
    photoUrl: null,
    contactInfo: {
      email: `district${district}@county.example`,
      website: null,
      offices: [],
    },
  })),
};

const QUERY_MATCHERS: Array<[(q: string) => boolean, () => unknown]> = [
  [(q) => q.includes("myProfile"), () => ({ myProfile: null })],
  // The state layer probes bills for its recent list. Unmocked, Apollo
  // reports a missing field and Next's dev overlay covers the page — which
  // fails locally while passing in CI's production build, so it is worth
  // mocking rather than living with.
  [
    (q) => q.includes("bills("),
    () => ({ bills: { items: [], total: 0, hasMore: false } }),
  ],
  [
    (q) => q.includes("myJurisdictions"),
    () => ({ myJurisdictions: mockJurisdictions }),
  ],
  [
    (q) => q.includes("myCountySupervisors"),
    () => ({ myCountySupervisors: mockSupervisors }),
  ],
  [(q) => q.includes("countyBoard("), () => ({ countyBoard: mockCountyBoard })],
  [(q) => q.includes("upcomingMeetings("), () => ({ upcomingMeetings: [] })],
  [
    (q) => q.includes("countyThresholds"),
    () => ({ countyThresholds: mockCountyThresholds }),
  ],
  [
    (q) => q.includes("representativesByDistricts"),
    () => ({ representativesByDistricts: [] }),
  ],
  [(q) => q.includes("regionInfo"), () => ({ regionInfo: mockRegionInfo })],
  [
    (q) => q.includes("petitionDocumentsForProposition"),
    () => ({ petitionDocumentsForProposition: [] }),
  ],
  [
    (q) => /proposition[\s(]/.test(q),
    () => ({
      proposition: {
        ...mockPropositions.items[0],
        fullText:
          "This proposition would amend the California Constitution to require commercial and industrial properties worth more than $3 million to be reassessed at current market value.",
      },
    }),
  ],
  [
    (q) => q.includes("propositions"),
    () => ({ propositions: mockPropositions }),
  ],
  [(q) => q.includes("meetings"), () => ({ meetings: mockMeetings })],
  [(q) => q.includes("myAddresses"), () => ({ myAddresses: [] })],
  [
    (q) => q.includes("representativesByDistricts"),
    () => ({ representativesByDistricts: [] }),
  ],
  [
    (q) => q.includes("myCountySupervisors"),
    () => ({ myCountySupervisors: [] }),
  ],
  [
    (q) => q.includes("representatives"),
    () => ({ representatives: mockRepresentatives }),
  ],
  [
    (q) => q.includes("independentExpenditures"),
    () => ({ independentExpenditures: mockIndependentExpenditures }),
  ],
  [
    (q) => q.includes("expenditures"),
    () => ({ expenditures: mockExpenditures }),
  ],
  [
    (q) => q.includes("contributions"),
    () => ({ contributions: mockContributions }),
  ],
  [(q) => q.includes("committees"), () => ({ committees: mockCommittees })],
];

// Returns mock data for a given GraphQL POST body, or null for unknown queries.
function resolveRegionQueryData(
  postData: Record<string, unknown> | null,
): unknown {
  if (!postData) return null;
  const opName = postData.operationName as string | undefined;
  if (opName && OPERATION_RESPONSES[opName]) {
    return OPERATION_RESPONSES[opName]();
  }
  const q = (postData.query as string) ?? "";
  const match = QUERY_MATCHERS.find(([predicate]) => predicate(q));
  return match ? match[1]() : null;
}

// Helper function to mock GraphQL API
async function mockRegionGraphQL(page: import("@playwright/test").Page) {
  // Set up auth session BEFORE page loads using addInitScript
  // This runs before any page JavaScript, ensuring auth is set before React hydrates
  await page.addInitScript(() => {
    localStorage.setItem(
      "auth_user",
      JSON.stringify({
        id: "test-user-id",
        email: "test@example.com",
        roles: ["user"],
      }),
    );
  });

  await page.route("**/api", async (route) => {
    const request = route.request();
    if (request.method() !== "POST") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ data: {} }),
      });
      return;
    }
    const data = resolveRegionQueryData(request.postDataJSON());
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ data: data ?? {} }),
    });
  });
}

test.describe("Region Page", () => {
  test.beforeEach(async ({ page }) => {
    await mockRegionGraphQL(page);
  });

  test("lands a reader with a saved address in their own county (Q5)", async ({
    page,
  }) => {
    await page.goto("/region");

    await expect(page).toHaveURL(/\/region\/county\/06097$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Sonoma County" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "All counties" }),
    ).toBeVisible();
  });

  test("offers city & town down a level, from the reader's county (#1478)", async ({
    page,
  }) => {
    // The city isn't in the record yet; the strip says so honestly with a
    // "Coming later" page rather than leaving the level out (decision 3).
    await page.goto("/region");
    await expect(page).toHaveURL(/\/region\/county\/06097$/);
    await expect(
      page
        .getByRole("navigation", { name: "Levels of government" })
        .getByRole("link", { name: /City & town/ }),
    ).toHaveAttribute("href", "/region/city");
  });

  test("leads the reader's county with their own supervisor (R3)", async ({
    page,
  }) => {
    await page.goto("/region");

    const act = page.getByRole("region", { name: "What you can do" });
    await expect(act.getByText("Your board member")).toBeVisible();
    await expect(act.getByText("Lynda Hopkins")).toBeVisible();
  });

  test("the five old destinations are still reachable from the state layer", async ({
    page,
  }) => {
    // They moved off /region rather than disappearing: this is the
    // regression that would hurt most, since /region was the most-linked
    // page in the authenticated app.
    await page.goto("/region/state");

    for (const href of [
      "/region/bills",
      "/region/propositions",
      "/region/legislative-committees",
      "/region/campaign-finance",
      "/region/representatives",
    ]) {
      await expect(page.locator(`a[href="${href}"]`).first()).toBeVisible();
    }
  });

  test("/region/meetings is still reachable by direct URL", async ({
    page,
  }) => {
    // The Meetings card was removed from the home page (#665) but the
    // route stays deployed for direct linking. Replaces the home-page
    // click-through that the previous version of this test exercised.
    await page.goto("/region/meetings");
    await expect(page).toHaveURL(/\/region\/meetings/);
  });
});

test.describe("Propositions Page", () => {
  test.beforeEach(async ({ page }) => {
    await mockRegionGraphQL(page);
  });

  test("should display page header", async ({ page }) => {
    await page.goto("/region/propositions");

    await expect(
      page.getByRole("heading", { name: "Propositions" }),
    ).toBeVisible();
    await expect(
      page.getByText("Ballot measures and initiatives for your region"),
    ).toBeVisible();
  });

  test("should display breadcrumb navigation", async ({ page }) => {
    await page.goto("/region/propositions");

    const breadcrumb = page
      .getByRole("navigation")
      .filter({ hasText: "Where you live" })
      .last();
    await expect(
      breadcrumb.getByRole("link", { name: /Where you live/i }),
    ).toBeVisible();
  });

  test("should display proposition cards", async ({ page }) => {
    await page.goto("/region/propositions");

    await expect(page.getByText("Proposition 1: Test Measure")).toBeVisible();
    await expect(page.getByText("Proposition 2: Passed Measure")).toBeVisible();
  });

  test("should display status badges", async ({ page }) => {
    await page.goto("/region/propositions");

    // Scoped to the card badges: the status filter added in #1155 puts the
    // same words in <option>s, so a bare getByText matches both.
    const cards = page.locator('a[href^="/region/propositions/"]');
    await expect(
      cards.getByText("Pending", { exact: true }).first(),
    ).toBeVisible();
    await expect(
      cards.getByText("Passed", { exact: true }).first(),
    ).toBeVisible();
  });

  test("should display pagination info", async ({ page }) => {
    await page.goto("/region/propositions");

    await expect(page.getByText(/Showing 1 - 2 of 2/)).toBeVisible();
  });

  test("should have disabled previous button on first page", async ({
    page,
  }) => {
    await page.goto("/region/propositions");

    await expect(page.getByRole("button", { name: "Previous" })).toBeDisabled();
  });

  test("should navigate back to region page via breadcrumb", async ({
    page,
  }) => {
    await page.goto("/region/propositions");

    const breadcrumb = page
      .getByRole("navigation")
      .filter({ hasText: "Where you live" })
      .last();
    await breadcrumb.getByRole("link", { name: /Where you live/i }).click();
    await expect(page).toHaveURL(/\/region(\/county\/06097)?$/);
  });
});

test.describe("Proposition Detail Page", () => {
  test.beforeEach(async ({ page }) => {
    await mockRegionGraphQL(page);
  });

  test("should navigate from list to detail page", async ({ page }) => {
    await page.goto("/region/propositions");

    await page
      .getByRole("link", { name: /Proposition 1: Test Measure/ })
      .click();
    await expect(page).toHaveURL(/\/region\/propositions\/1/);
  });

  test("should display proposition header", async ({ page }) => {
    await page.goto("/region/propositions/1");

    await expect(
      page.getByRole("paragraph").filter({ hasText: "prop-1" }),
    ).toBeVisible();
    await expect(page.getByText("Proposition 1: Test Measure")).toBeVisible();
    await expect(page.getByText("Pending", { exact: true })).toBeVisible();
  });

  test("should display Layer 1 by default with summary and Learn More", async ({
    page,
  }) => {
    await page.goto("/region/propositions/1");

    // Layer 1 falls back to the scrape `summary` when the analyzer hasn't
    // yet populated `analysisSummary` (the e2e fixture has no analysis).
    await expect(
      page.getByText("This is a test proposition summary."),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Learn More" }),
    ).toBeVisible();
  });

  test("should show layer indicator at position 1", async ({ page }) => {
    await page.goto("/region/propositions/1");

    const quickViewBtn = page.getByRole("button", { name: /Quick View/ });
    await expect(quickViewBtn).toBeVisible();
    await expect(quickViewBtn).toHaveAttribute("aria-current", "step");
  });

  test("should navigate to Layer 2 when Learn More is clicked", async ({
    page,
  }) => {
    await page.goto("/region/propositions/1");

    await page.getByRole("button", { name: "Learn More" }).click();

    // Layer 2 leads with the "Key Provisions" section. Without analyzer
    // output the bullets are replaced by the analysis-pending placeholder,
    // but the section heading + the See Both Sides nav button still render.
    await expect(
      page.getByRole("heading", { name: "Key Provisions" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "See Both Sides" }),
    ).toBeVisible();
  });

  test("should show fullText inside the Layer 4 segmented view", async ({
    page,
  }) => {
    // fullText moved from Layer 2 to Layer 4's SegmentedFullText, which
    // auto-expands its single fallback section when no analyzer-provided
    // sections are present.
    await page.goto("/region/propositions/1");

    await page.getByRole("button", { name: /Deep Dive/ }).click();

    await expect(
      page.getByText(/amend the California Constitution/),
    ).toBeVisible();
  });

  test("should navigate to Layer 3 when See Both Sides is clicked", async ({
    page,
  }) => {
    await page.goto("/region/propositions/1");

    await page.getByRole("button", { name: "Learn More" }).click();
    await page.getByRole("button", { name: "See Both Sides" }).click();

    await expect(page.getByText("Best Arguments From Each Side")).toBeVisible();
    await expect(page.getByText("Arguments For")).toBeVisible();
    await expect(page.getByText("Arguments Against")).toBeVisible();
  });

  test("should navigate to Layer 4 when Full Details & Sources is clicked", async ({
    page,
  }) => {
    await page.goto("/region/propositions/1");

    await page.getByRole("button", { name: /Both Sides/ }).click();
    await page.getByRole("button", { name: "Full Details & Sources" }).click();

    await expect(page.getByText("Full Documentation")).toBeVisible();
    await expect(
      page.getByRole("link", { name: /Official Source/ }),
    ).toBeVisible();
  });

  test("should return to Layer 1 when Back to Summary is clicked", async ({
    page,
  }) => {
    await page.goto("/region/propositions/1");

    await page.getByRole("button", { name: /Both Sides/ }).click();
    await page.getByRole("button", { name: "Back to Summary" }).click();

    await expect(
      page.getByRole("button", { name: "Learn More" }),
    ).toBeVisible();
  });

  test("should navigate via layer indicator dots", async ({ page }) => {
    await page.goto("/region/propositions/1");

    // Jump directly to Deep Dive
    await page.getByRole("button", { name: /Deep Dive/ }).click();
    await expect(page.getByText("Full Documentation")).toBeVisible();

    // Jump back to Quick View
    await page.getByRole("button", { name: /Quick View/ }).click();
    await expect(
      page.getByRole("button", { name: "Learn More" }),
    ).toBeVisible();
  });

  test("should display breadcrumb with links", async ({ page }) => {
    await page.goto("/region/propositions/1");

    const propositionsLink = page.getByRole("link", { name: "Propositions" });
    await expect(propositionsLink).toBeVisible();

    await propositionsLink.click();
    await expect(page).toHaveURL(/\/region\/propositions$/);
  });

  // #679: when civics.lifecycleStages isn't loaded (or the proposition has
  // no lifecycleStageId), the bar and the citizen-action CTA must both be
  // suppressed without affecting the rest of the page. The default fixture
  // has no civics → both should be absent and the page still renders.
  test("lifecycle progress bar is suppressed when civics data is empty", async ({
    page,
  }) => {
    await page.goto("/region/propositions/1");

    await expect(page.getByText("Proposition 1: Test Measure")).toBeVisible();
    await expect(page.getByRole("list", { name: /lifecycle/i })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Take action/i })).toHaveCount(
      0,
    );
  });
});

test.describe("Meetings Page", () => {
  test.beforeEach(async ({ page }) => {
    await mockRegionGraphQL(page);
  });

  test("should display page header", async ({ page }) => {
    await page.goto("/region/meetings");

    await expect(page.getByRole("heading", { name: "Meetings" })).toBeVisible();
    await expect(
      page.getByText("Legislative sessions and public hearings"),
    ).toBeVisible();
  });

  test("should display meeting cards", async ({ page }) => {
    await page.goto("/region/meetings");

    await expect(page.getByText("City Council Regular Meeting")).toBeVisible();
    await expect(page.getByText("Planning Commission Hearing")).toBeVisible();
  });

  test("should display meeting bodies", async ({ page }) => {
    await page.goto("/region/meetings");

    await expect(page.getByText("City Council", { exact: true })).toBeVisible();
    await expect(
      page.getByText("Planning Commission", { exact: true }),
    ).toBeVisible();
  });

  test("should display meeting locations", async ({ page }) => {
    await page.goto("/region/meetings");

    await expect(page.getByText("City Hall, Room 201")).toBeVisible();
    await expect(page.getByText("City Hall, Room 305")).toBeVisible();
  });

  test("should display agenda links when available", async ({ page }) => {
    await page.goto("/region/meetings");

    // Wait for content to load
    await expect(page.getByText("City Council Regular Meeting")).toBeVisible();

    const agendaLinks = await page.getByRole("link", { name: /Agenda/i }).all();
    expect(agendaLinks.length).toBe(2);
  });

  test("should show Past badge for past meetings", async ({ page }) => {
    await page.goto("/region/meetings");

    await expect(page.getByText("Past")).toBeVisible();
  });
});

test.describe("Representatives Page", () => {
  test.beforeEach(async ({ page }) => {
    await mockRegionGraphQL(page);
  });

  test("should display page header", async ({ page }) => {
    await page.goto("/region/representatives");

    await expect(
      page.getByRole("heading", { name: "Representatives", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Elected officials and legislators"),
    ).toBeVisible();
  });

  test("should display representative cards", async ({ page }) => {
    await page.goto("/region/representatives");

    await expect(page.getByText("Jane Smith")).toBeVisible();
    await expect(page.getByText("John Doe")).toBeVisible();
  });

  test("should display chamber information", async ({ page }) => {
    await page.goto("/region/representatives");

    // Wait for cards to load
    await expect(page.getByText("Jane Smith")).toBeVisible();

    // Scoped by label: the authed header also has a search combobox (#1154),
    // so a bare getByRole("combobox") is ambiguous.
    const filterSelect = page.getByLabel("Filter:");
    await expect(filterSelect).toBeVisible();

    // Verify chambers exist by checking card content contains chamber text
    const cardContent = await page
      .locator('a[href*="/region/representatives/"]')
      .first()
      .textContent();
    expect(cardContent).toBeTruthy();
  });

  test("should display party badges", async ({ page }) => {
    await page.goto("/region/representatives");

    await expect(page.getByText("Democrat")).toBeVisible();
    await expect(page.getByText("Republican")).toBeVisible();
  });

  test("should link cards to representative detail page", async ({ page }) => {
    await page.goto("/region/representatives");

    const card = page.getByRole("link", { name: /Jane Smith/i });
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute("href", /\/region\/representatives\/.+/);
  });

  test("should have chamber filter dropdown", async ({ page }) => {
    await page.goto("/region/representatives");

    await expect(page.getByText("Filter:")).toBeVisible();
    await expect(page.getByLabel("Filter:")).toBeVisible();
  });

  test("should filter by chamber when selected", async ({ page }) => {
    await page.goto("/region/representatives");

    const select = page.getByLabel("Filter:");
    await select.selectOption("Senate");

    await expect(select).toHaveValue("Senate");
  });

  test("should show add-address prompt in My Representatives when no address", async ({
    page,
  }) => {
    await page.goto("/region/representatives");

    // No address mocked → prompt shown
    await expect(page.getByText("My Representatives")).toBeVisible();
    await expect(page.getByText(/Add an address/i)).toBeVisible();
    await expect(
      page.getByRole("link", { name: "profile settings", exact: true }),
    ).toBeVisible();
  });

  test("should show All Representatives section below My Representatives", async ({
    page,
  }) => {
    await page.goto("/region/representatives");

    await expect(
      page.getByRole("heading", { name: "All Representatives" }),
    ).toBeVisible();

    // Master list reps still present
    await expect(page.getByText("Jane Smith")).toBeVisible();
    await expect(page.getByText("John Doe")).toBeVisible();
  });
});

test.describe("Representative Detail Page", () => {
  test.beforeEach(async ({ page }) => {
    await mockRegionGraphQL(page);
  });

  test("should display persistent header with name, party, chamber, district", async ({
    page,
  }) => {
    await page.goto("/region/representatives/1");

    await expect(
      page.getByRole("heading", { name: "Jane Smith" }),
    ).toBeVisible();
    await expect(page.getByText("Democrat")).toBeVisible();
    // "Senate" appears in bio text and the source-attribution link too;
    // exact match scopes to the chamber badge.
    await expect(page.getByText("Senate", { exact: true })).toBeVisible();
    await expect(page.getByText("District 5")).toBeVisible();
  });

  test("should display compact contact chips in header (email, website, phone)", async ({
    page,
  }) => {
    await page.goto("/region/representatives/1");

    await expect(page.getByText("jane.smith@example.gov")).toBeVisible();
    // Website displayed as hostname only
    await expect(page.getByText("example.com/janesmith")).toBeVisible();
    // Primary phone in the header chip
    await expect(page.getByText("555-1234").first()).toBeVisible();
  });

  test("should default to Who They Are (Layer 1) with bio and offices", async ({
    page,
  }) => {
    await page.goto("/region/representatives/1");

    // Bio visible
    await expect(page.getByText("Biography")).toBeVisible();
    await expect(
      page.getByText("Jane Smith has served in the Senate since 2020."),
    ).toBeVisible();
    // Offices visible
    await expect(page.getByText("Where to Reach Them")).toBeVisible();
    await expect(page.getByText("Capitol Office")).toBeVisible();
    // Layer 2 content NOT visible yet
    await expect(page.getByText("Committee Assignments")).not.toBeVisible();
  });

  test("should show Who They Are as the current layer indicator", async ({
    page,
  }) => {
    await page.goto("/region/representatives/1");

    const whoTheyAre = page.getByRole("button", { name: /Who They Are/ });
    await expect(whoTheyAre).toBeVisible();
    await expect(whoTheyAre).toHaveAttribute("aria-current", "step");
  });

  test("should advance to What They Care About (Layer 2) via CTA", async ({
    page,
  }) => {
    await page.goto("/region/representatives/1");

    // Both the nav dot and the content CTA match; the content CTA is last
    const candidates = page.getByRole("button", {
      name: "What They Care About",
    });
    await candidates.last().click();

    await expect(page.getByText("Committee Assignments")).toBeVisible();
  });

  test("What They Care About shows committees grouped by leadership", async ({
    page,
  }) => {
    await page.goto("/region/representatives/1");
    await page
      .getByRole("button", { name: "What They Care About" })
      .last()
      .click();

    await expect(page.getByText("Leadership")).toBeVisible();
    await expect(page.getByText("Judiciary")).toBeVisible();
    await expect(page.getByText("Chair")).toBeVisible();
    await expect(page.getByText("Budget")).toBeVisible();
  });

  test("should advance to What They've Done (Layer 3) via CTA", async ({
    page,
  }) => {
    await page.goto("/region/representatives/1");
    await page
      .getByRole("button", { name: "What They Care About" })
      .last()
      .click();
    await page
      .getByRole("button", { name: /What They'?ve Done/ })
      .last()
      .click();

    // L3 leads with the live activity feed (#665); "Authored Bills"
    // remains as a placeholder section, while "Voting Record" was
    // dropped because the per-rep vote attribution work is V2. #594
    // adds the parallel "Co-authored Bills" section.
    await expect(
      page.getByRole("heading", { name: "Recent activity" }),
    ).toBeVisible();
    // "Authored Bills" needs exact: true to avoid matching "Co-authored Bills".
    await expect(
      page.getByRole("heading", { name: "Authored Bills", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Co-authored Bills" }),
    ).toBeVisible();
  });

  test("should advance to How They Are Supported (Layer 4) via CTA", async ({
    page,
  }) => {
    await page.goto("/region/representatives/1");
    await page
      .getByRole("button", { name: "What They Care About" })
      .last()
      .click();
    await page
      .getByRole("button", { name: /What They'?ve Done/ })
      .last()
      .click();
    await page
      .getByRole("button", { name: "How They Are Supported" })
      .last()
      .click();

    await expect(
      page.getByRole("heading", { name: "Campaign Finance" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: /Sources.*Attribution/i }),
    ).toBeVisible();
  });

  test("should navigate layers via LayerNav dots directly", async ({
    page,
  }) => {
    await page.goto("/region/representatives/1");

    // Jump directly to Layer 4 via nav dot
    await page
      .getByRole("button", { name: "How They Are Supported" })
      .first()
      .click();
    await expect(
      page.getByRole("heading", { name: "Campaign Finance" }),
    ).toBeVisible();

    // Jump back to Layer 1 via nav dot
    await page.getByRole("button", { name: /Who They Are/ }).click();
    await expect(page.getByText("Biography")).toBeVisible();
  });

  test("Back to Summary returns to Who They Are from Layer 4", async ({
    page,
  }) => {
    await page.goto("/region/representatives/1");
    await page
      .getByRole("button", { name: "How They Are Supported" })
      .first()
      .click();
    await page.getByRole("button", { name: "Back to Summary" }).click();

    await expect(page.getByText("Biography")).toBeVisible();
  });

  test("persistent header stays visible across all layers", async ({
    page,
  }) => {
    await page.goto("/region/representatives/1");

    await expect(
      page.getByRole("heading", { name: "Jane Smith" }),
    ).toBeVisible();

    await page
      .getByRole("button", { name: "How They Are Supported" })
      .first()
      .click();
    await expect(
      page.getByRole("heading", { name: "Jane Smith" }),
    ).toBeVisible();
  });
});

test.describe("Region Pages - Error Handling", () => {
  test("shows an error when the reader's jurisdictions fail to load", async ({
    page,
  }) => {
    // Set up auth session first
    await page.addInitScript(() => {
      localStorage.setItem(
        "auth_user",
        JSON.stringify({
          id: "test-user-id",
          email: "test@example.com",
          roles: ["user"],
        }),
      );
    });

    await page.route("**/api", async (route) => {
      const request = route.request();
      if (request.method() !== "POST") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ data: {} }),
        });
        return;
      }
      const postData = request.postDataJSON();

      if (postData?.query?.includes("myJurisdictions")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            errors: [{ message: "Failed to load jurisdictions" }],
          }),
        });
      } else {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ data: {} }),
        });
      }
    });

    await page.goto("/region");

    // A failure resolving the reader's districts must say so rather than
    // send them on, or render an empty page: swallow-to-empty is the
    // mistake this suite exists to prevent.
    // Not sent on to a county: no county page link, and no redirect.
    await expect(page.locator('a[href^="/region/county/"]')).toHaveCount(0);
    await expect(page).toHaveURL(/\/region$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Sonoma County" }),
    ).toHaveCount(0);
  });

  test("should show error message when propositions fail to load", async ({
    page,
  }) => {
    // Set up auth session first
    await page.addInitScript(() => {
      localStorage.setItem(
        "auth_user",
        JSON.stringify({
          id: "test-user-id",
          email: "test@example.com",
          roles: ["user"],
        }),
      );
    });

    await page.route("**/api", async (route) => {
      const request = route.request();
      if (request.method() !== "POST") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ data: {} }),
        });
        return;
      }
      const postData = request.postDataJSON();

      if (postData?.query?.includes("propositions")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            errors: [{ message: "Failed to load propositions" }],
          }),
        });
      } else {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ data: {} }),
        });
      }
    });

    await page.goto("/region/propositions");

    await expect(page.getByText(/Failed to load propositions/i)).toBeVisible();
  });
});

test.describe("Region Pages - Loading State", () => {
  test("should show loading skeleton on region page", async ({ page }) => {
    // Set up auth session first
    await page.addInitScript(() => {
      localStorage.setItem(
        "auth_user",
        JSON.stringify({
          id: "test-user-id",
          email: "test@example.com",
          roles: ["user"],
        }),
      );
    });

    // Delay the response to show loading state
    await page.route("**/api", async (route) => {
      const request = route.request();
      if (request.method() !== "POST") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ data: {} }),
        });
        return;
      }
      const postData = request.postDataJSON();

      // The statewide view's own read (#1476) as well as regionInfo:
      // delaying only a query the page no longer waits on let the skeleton
      // come and go before the assertion looked (#1111).
      if (/regionInfo|countyThresholds/.test(postData?.query ?? "")) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            data: { regionInfo: mockRegionInfo, countyThresholds: [] },
          }),
        });
      } else {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ data: {} }),
        });
      }
    });

    await page.goto("/region");

    // Use Playwright's auto-waiting expect — `count()` was racing the
    // render and intermittently observed 0 skeletons after the response
    // already resolved. `toBeVisible` retries until at least one skeleton
    // node is in the DOM (within the test timeout).
    await expect(page.locator(".animate-pulse").first()).toBeVisible();
  });
});

test.describe("Region Pages - Accessibility", () => {
  test.beforeEach(async ({ page }) => {
    await mockRegionGraphQL(page);
  });

  test("Region page should have no WCAG 2.2 AA violations", async ({
    page,
  }) => {
    await page.goto("/region");
    // The reader lands in their county (#1477); wait for it to load.
    await expect(
      page.getByRole("heading", { level: 1, name: "Sonoma County" }),
    ).toBeVisible();

    const violations = await checkAccessibility(page);
    expect(violations).toEqual([]);
  });

  test("Proposition detail page Layer 1 should have no WCAG 2.2 AA violations", async ({
    page,
  }) => {
    await page.goto("/region/propositions/1");
    await expect(page.getByText("Proposition 1: Test Measure")).toBeVisible();
    // Wait for layer-enter animation (250ms) to complete so colors are fully rendered
    await page.waitForTimeout(400);

    const violations = await checkAccessibility(page);
    expect(violations).toEqual([]);
  });

  test("Proposition detail page Layer 2 should have no WCAG 2.2 AA violations", async ({
    page,
  }) => {
    await page.goto("/region/propositions/1");
    await page.getByRole("button", { name: "Learn More" }).click();
    await expect(
      page.getByRole("heading", { name: "Key Provisions" }),
    ).toBeVisible();
    // Wait for layer-enter animation (250ms) to complete so colors are fully rendered
    await page.waitForTimeout(400);

    const violations = await checkAccessibility(page);
    expect(violations).toEqual([]);
  });

  test("Propositions page should have no WCAG 2.2 AA violations", async ({
    page,
  }) => {
    await page.goto("/region/propositions");
    // Wait for content to load
    await expect(
      page.getByRole("heading", { name: "Propositions" }),
    ).toBeVisible();

    const violations = await checkAccessibility(page);
    expect(violations).toEqual([]);
  });

  test("Meetings page should have no WCAG 2.2 AA violations", async ({
    page,
  }) => {
    await page.goto("/region/meetings");
    // Wait for content to load
    await expect(page.getByRole("heading", { name: "Meetings" })).toBeVisible();

    const violations = await checkAccessibility(page);
    expect(violations).toEqual([]);
  });

  test("Representatives page should have no WCAG 2.2 AA violations", async ({
    page,
  }) => {
    await page.goto("/region/representatives");
    // Wait for content to load
    await expect(
      page.getByRole("heading", { name: "Representatives", exact: true }),
    ).toBeVisible();

    const violations = await checkAccessibility(page);
    expect(violations).toEqual([]);
  });

  test("Representative detail page Layer 1 should have no WCAG 2.2 AA violations", async ({
    page,
  }) => {
    await page.goto("/region/representatives/1");
    await expect(
      page.getByRole("heading", { name: "Jane Smith" }),
    ).toBeVisible();
    await page.waitForTimeout(400);

    const violations = await checkAccessibility(page);
    expect(violations).toEqual([]);
  });

  test("Representative detail page Layer 2 should have no WCAG 2.2 AA violations", async ({
    page,
  }) => {
    await page.goto("/region/representatives/1");
    await page
      .getByRole("button", { name: "What They Care About" })
      .last()
      .click();
    await expect(page.getByText("Committee Assignments")).toBeVisible();
    await page.waitForTimeout(400);

    const violations = await checkAccessibility(page);
    expect(violations).toEqual([]);
  });

  // Regression for #1213. The sticky breadcrumb bar used to be translucent
  // (bg-surface/85 + backdrop-blur), which left it with no fixed background
  // colour — its effective one was whatever had scrolled behind it. At the
  // foot of the Layer 2 page dark content sits under the bar and its links
  // measured 3.78:1. That is what the intermittent Layer 2 failure was: the
  // layer switch shortens the document, so the browser clamps the scroll
  // offset, and whether the clamp lands on the bottom depends on how much
  // async content has loaded by then.
  test("breadcrumb bar keeps contrast at the foot of the page", async ({
    page,
  }) => {
    await page.goto("/region/representatives/1");
    await page
      .getByRole("button", { name: "What They Care About" })
      .last()
      .click();
    await expect(page.getByText("Committee Assignments")).toBeVisible();
    // The layer fades in over 250ms and axe blends a text node's foreground
    // against its ancestors' opacity, so scanning mid-fade measures washed-out
    // text. Wait the fade out rather than guessing at a timeout.
    await page.evaluate(() =>
      Promise.all(
        Array.from(document.querySelectorAll(".animate-layer-enter")).flatMap(
          (el) => el.getAnimations().map((a) => a.finished.catch(() => null)),
        ),
      ),
    );

    await page.evaluate(() =>
      window.scrollTo({
        top: document.documentElement.scrollHeight,
        behavior: "instant",
      }),
    );
    await expect
      .poll(async () =>
        page.evaluate(
          () =>
            window.scrollY +
            window.innerHeight -
            document.documentElement.scrollHeight,
        ),
      )
      .toBeGreaterThan(-2);

    const violations = await checkAccessibility(page);
    expect(violations).toEqual([]);
  });

  test("Campaign Finance hub page should have no WCAG 2.2 AA violations", async ({
    page,
  }) => {
    await page.goto("/region/campaign-finance");
    await expect(
      page.getByRole("heading", { name: "Campaign Finance" }),
    ).toBeVisible();

    const violations = await checkAccessibility(page);
    expect(violations).toEqual([]);
  });

  test("Committees page should have no WCAG 2.2 AA violations", async ({
    page,
  }) => {
    await page.goto("/region/campaign-finance/committees");
    await expect(
      page.getByRole("heading", { name: "Committees" }),
    ).toBeVisible();

    const violations = await checkAccessibility(page);
    expect(violations).toEqual([]);
  });

  test("Contributions page should have no WCAG 2.2 AA violations", async ({
    page,
  }) => {
    await page.goto("/region/campaign-finance/contributions");
    await expect(
      page.getByRole("heading", { name: "Contributions" }),
    ).toBeVisible();

    const violations = await checkAccessibility(page);
    expect(violations).toEqual([]);
  });

  test("Expenditures page should have no WCAG 2.2 AA violations", async ({
    page,
  }) => {
    await page.goto("/region/campaign-finance/expenditures");
    await expect(
      page.getByRole("heading", { name: "Expenditures" }),
    ).toBeVisible();

    const violations = await checkAccessibility(page);
    expect(violations).toEqual([]);
  });

  test("Independent Expenditures page should have no WCAG 2.2 AA violations", async ({
    page,
  }) => {
    await page.goto("/region/campaign-finance/independent-expenditures");
    await expect(
      page.getByRole("heading", { name: "Independent Expenditures" }),
    ).toBeVisible();

    const violations = await checkAccessibility(page);
    expect(violations).toEqual([]);
  });
});

test.describe("Region Pages - Keyboard Navigation", () => {
  test.beforeEach(async ({ page }) => {
    await mockRegionGraphQL(page);
  });

  test("should be able to navigate region page with keyboard", async ({
    page,
  }) => {
    await page.goto("/region");
    await expect(
      page.getByRole("heading", { level: 1, name: "Sonoma County" }),
    ).toBeVisible();

    // Tab through the page
    await page.keyboard.press("Tab");

    // Should be able to focus on interactive elements
    const activeElement = await page.evaluate(
      () => document.activeElement?.tagName,
    );
    expect(activeElement).toBeTruthy();
  });

  test("should be able to navigate pagination with keyboard", async ({
    page,
  }) => {
    await page.goto("/region/propositions");
    await expect(
      page.getByRole("heading", { name: "Propositions" }),
    ).toBeVisible();

    // Verify pagination buttons exist (use exact match to avoid Next.js Dev Tools button)
    const previousButton = page.getByRole("button", {
      name: "Previous",
      exact: true,
    });
    const nextButton = page.getByRole("button", { name: "Next", exact: true });

    await expect(previousButton).toBeVisible();
    await expect(nextButton).toBeVisible();

    // Previous should be disabled on first page
    await expect(previousButton).toBeDisabled();
  });

  test("focus should be visible on interactive elements", async ({ page }) => {
    await page.goto("/region");
    await expect(
      page.getByRole("heading", { level: 1, name: "Sonoma County" }),
    ).toBeVisible();

    // Tab to first focusable element
    await page.keyboard.press("Tab");

    // Check that there's a visible focus indicator
    const focusedElement = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el) return null;
      const styles = globalThis.getComputedStyle(el);
      return {
        outline: styles.outline,
        boxShadow: styles.boxShadow,
      };
    });

    // Element should have some focus styling
    expect(
      focusedElement?.outline !== "none" ||
        focusedElement?.boxShadow !== "none",
    ).toBeTruthy();
  });
});

test.describe("Region Pages - Responsive Design", () => {
  test.beforeEach(async ({ page }) => {
    await mockRegionGraphQL(page);
  });

  test("should display correctly on mobile viewport", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/region");

    await expect(
      page.getByRole("heading", { level: 1, name: "Sonoma County" }),
    ).toBeVisible();
    // The reader's county (#1477), with every other county a tap away.
    await expect(
      page.getByRole("link", { name: "All counties" }),
    ).toBeVisible();
  });

  test("representatives should display in single column on mobile", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/region/representatives");

    await expect(page.getByText("Jane Smith")).toBeVisible();
    await expect(page.getByText("John Doe")).toBeVisible();
  });

  test("representative detail layers navigate correctly on mobile", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/region/representatives/1");

    await expect(
      page.getByRole("heading", { name: "Jane Smith" }),
    ).toBeVisible();
    // Bio visible on default layer
    await expect(page.getByText("Biography")).toBeVisible();

    // Advance to What They Care About on narrow viewport
    await page
      .getByRole("button", { name: "What They Care About" })
      .last()
      .click();
    await expect(page.getByText("Committee Assignments")).toBeVisible();
  });

  test("should display correctly on tablet viewport", async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto("/region");

    await expect(
      page.getByRole("heading", { level: 1, name: "Sonoma County" }),
    ).toBeVisible();
  });

  test("proposition detail page should display correctly on mobile", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/region/propositions/1");

    await expect(page.getByText("Proposition 1: Test Measure")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Learn More" }),
    ).toBeVisible();

    // Navigate to Layer 3 to check two-column layout stacks on mobile
    await page.getByRole("button", { name: /Both Sides/ }).click();
    await expect(page.getByText("Arguments For")).toBeVisible();
    await expect(page.getByText("Arguments Against")).toBeVisible();
  });

  test("campaign finance hub should display correctly on mobile", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/region/campaign-finance");

    await expect(
      page.getByRole("heading", { name: "Campaign Finance" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Committees" }),
    ).toBeVisible();
  });
});

// ==========================================
// CAMPAIGN FINANCE PAGES
// ==========================================

test.describe("Campaign Finance Hub Page", () => {
  test.beforeEach(async ({ page }) => {
    await mockRegionGraphQL(page);
  });

  test("should display page header", async ({ page }) => {
    await page.goto("/region/campaign-finance");

    await expect(
      page.getByRole("heading", { name: "Campaign Finance" }),
    ).toBeVisible();
    await expect(
      page.getByText(
        "Committees, contributions, and expenditures for your region",
      ),
    ).toBeVisible();
  });

  test("should display breadcrumb navigation", async ({ page }) => {
    await page.goto("/region/campaign-finance");

    const breadcrumb = page
      .getByRole("navigation")
      .filter({ hasText: "Where you live" })
      .last();
    await expect(
      breadcrumb.getByRole("link", { name: /Where you live/i }),
    ).toBeVisible();
  });

  test("should display four sub-category cards", async ({ page }) => {
    await page.goto("/region/campaign-finance");

    await expect(
      page.getByRole("heading", { name: "Committees" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Contributions" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Expenditures", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Independent Expenditures" }),
    ).toBeVisible();
  });

  test("should navigate to committees page", async ({ page }) => {
    await page.goto("/region/campaign-finance");

    await page
      .getByRole("link", { name: /Committees/i })
      .first()
      .click();
    await expect(page).toHaveURL(/\/region\/campaign-finance\/committees/);
  });

  test("should navigate back to region page via breadcrumb", async ({
    page,
  }) => {
    await page.goto("/region/campaign-finance");

    const breadcrumb = page
      .getByRole("navigation")
      .filter({ hasText: "Where you live" })
      .last();
    await breadcrumb.getByRole("link", { name: /Where you live/i }).click();
    await expect(page).toHaveURL(/\/region(\/county\/06097)?$/);
  });
});

test.describe("Committees Page", () => {
  test.beforeEach(async ({ page }) => {
    await mockRegionGraphQL(page);
  });

  test("should display page header", async ({ page }) => {
    await page.goto("/region/campaign-finance/committees");

    await expect(
      page.getByRole("heading", { name: "Committees" }),
    ).toBeVisible();
    await expect(
      page.getByText("Campaign committees and PACs for your region"),
    ).toBeVisible();
  });

  test("should display committee cards", async ({ page }) => {
    await page.goto("/region/campaign-finance/committees");

    await expect(page.getByText("Citizens for Progress")).toBeVisible();
    await expect(page.getByText("Smith for Governor")).toBeVisible();
  });

  test("should display type and status badges", async ({ page }) => {
    await page.goto("/region/campaign-finance/committees");

    await expect(page.getByText("pac", { exact: true })).toBeVisible();
    await expect(page.getByText("candidate", { exact: true })).toBeVisible();
    await expect(page.getByText("active", { exact: true })).toBeVisible();
    await expect(page.getByText("terminated", { exact: true })).toBeVisible();
  });

  test("should display pagination info", async ({ page }) => {
    await page.goto("/region/campaign-finance/committees");

    await expect(page.getByText(/Showing 1 - 2 of 2/)).toBeVisible();
  });

  test("should have breadcrumb with Campaign Finance link", async ({
    page,
  }) => {
    await page.goto("/region/campaign-finance/committees");

    await expect(
      page.getByRole("link", { name: /Campaign Finance/i }),
    ).toBeVisible();
  });
});

test.describe("Contributions Page", () => {
  test.beforeEach(async ({ page }) => {
    await mockRegionGraphQL(page);
  });

  test("should display page header", async ({ page }) => {
    await page.goto("/region/campaign-finance/contributions");

    await expect(
      page.getByRole("heading", { name: "Contributions" }),
    ).toBeVisible();
  });

  test("should display contribution cards with donor names", async ({
    page,
  }) => {
    await page.goto("/region/campaign-finance/contributions");

    await expect(page.getByText("Jane Doe")).toBeVisible();
    await expect(page.getByText("ACME Corp PAC")).toBeVisible();
  });

  test("should format currency amounts", async ({ page }) => {
    await page.goto("/region/campaign-finance/contributions");

    await expect(page.getByText("$500.50")).toBeVisible();
    await expect(page.getByText("$10,000.00")).toBeVisible();
  });

  test("should display donor type badges", async ({ page }) => {
    await page.goto("/region/campaign-finance/contributions");

    await expect(page.getByText("individual")).toBeVisible();
    await expect(page.getByText("committee", { exact: true })).toBeVisible();
  });

  test("should display pagination info", async ({ page }) => {
    await page.goto("/region/campaign-finance/contributions");

    await expect(page.getByText(/Showing 1 - 2 of 2/)).toBeVisible();
  });
});

test.describe("Expenditures Page", () => {
  test.beforeEach(async ({ page }) => {
    await mockRegionGraphQL(page);
  });

  test("should display page header", async ({ page }) => {
    await page.goto("/region/campaign-finance/expenditures");

    await expect(
      page.getByRole("heading", { name: "Expenditures" }),
    ).toBeVisible();
  });

  test("should display expenditure cards", async ({ page }) => {
    await page.goto("/region/campaign-finance/expenditures");

    await expect(page.getByText("Ad Agency Inc")).toBeVisible();
    await expect(page.getByText("Consulting Group LLC")).toBeVisible();
  });

  test("should format currency amounts", async ({ page }) => {
    await page.goto("/region/campaign-finance/expenditures");

    await expect(page.getByText("$15,000.00")).toBeVisible();
    await expect(page.getByText("$5,000.00")).toBeVisible();
  });

  test("should display support/oppose badges", async ({ page }) => {
    await page.goto("/region/campaign-finance/expenditures");

    await expect(page.getByText("support")).toBeVisible();
    await expect(page.getByText("oppose")).toBeVisible();
  });
});

test.describe("Independent Expenditures Page", () => {
  test.beforeEach(async ({ page }) => {
    await mockRegionGraphQL(page);
  });

  test("should display page header", async ({ page }) => {
    await page.goto("/region/campaign-finance/independent-expenditures");

    await expect(
      page.getByRole("heading", { name: "Independent Expenditures" }),
    ).toBeVisible();
  });

  test("should display committee names", async ({ page }) => {
    await page.goto("/region/campaign-finance/independent-expenditures");

    await expect(page.getByText("Super PAC for Justice")).toBeVisible();
    await expect(page.getByText("Citizens Against Prop X")).toBeVisible();
  });

  test("should format currency amounts", async ({ page }) => {
    await page.goto("/region/campaign-finance/independent-expenditures");

    await expect(page.getByText("$50,000.00")).toBeVisible();
    await expect(page.getByText("$25,000.00")).toBeVisible();
  });

  test("should display support/oppose badges", async ({ page }) => {
    await page.goto("/region/campaign-finance/independent-expenditures");

    await expect(page.getByText("support")).toBeVisible();
    await expect(page.getByText("oppose")).toBeVisible();
  });

  test("should display candidate and proposition targets", async ({ page }) => {
    await page.goto("/region/campaign-finance/independent-expenditures");

    await expect(page.getByText("Candidate: Jane Smith")).toBeVisible();
    await expect(page.getByText("Proposition: Proposition X")).toBeVisible();
  });
});

test.describe("Bill Detail Page — History tab (#666)", () => {
  test.beforeEach(async ({ page }) => {
    await mockRegionGraphQL(page);
  });

  test("exposes a History tab and renders the activity feed when selected", async ({
    page,
  }) => {
    await page.goto("/region/bills/bill-ab1897");

    await expect(
      page.getByRole("button", { name: "History", exact: true }),
    ).toBeVisible();

    await page.getByRole("button", { name: "History", exact: true }).click();

    await expect(
      page.getByRole("heading", { name: /What has happened to this bill/ }),
    ).toBeVisible();
    await expect(page.getByTestId("bill-activity-feed")).toBeVisible();
    await expect(page.getByText("Showing 1 of 1 record")).toBeVisible();
  });

  test("filter dropdown narrows the feed by action type", async ({ page }) => {
    await page.goto("/region/bills/bill-ab1897");
    await page.getByRole("button", { name: "History", exact: true }).click();

    const filter = page.getByLabel("Filter bill activity by type");
    await expect(filter).toBeVisible();
    await filter.selectOption("engrossment");
    // Mock router returns the same fixture for any filter — assert the
    // dropdown wiring + persistent feed presence; the value-level filtering
    // is covered by the backend resolver tests.
    await expect(page.getByTestId("bill-activity-feed")).toBeVisible();
  });
});
