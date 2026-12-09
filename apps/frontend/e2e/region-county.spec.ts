import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import {
  MAX_LAYOUT_SHIFT,
  cumulativeLayoutShift,
  routeLateCountyShape,
} from "./utils/test-helpers";

/**
 * A county's page (#1477): any county, for anyone. Sonoma has a board, lines
 * and a meeting; Alpine has nothing loaded but its threshold. Each signed out,
 * and signed in with an address in Sonoma.
 *
 * The API is mocked, and the county outlines are refused, so no shape
 * section renders: that path has its own tests.
 */

const threshold = (
  fips: string,
  name: string,
  population: number,
  signaturesRequired: number,
) => ({
  fips,
  name,
  gubernatorialVotes: signaturesRequired * 10,
  gubernatorialYear: 2022,
  registeredVoters: population / 2,
  population,
  populationSource: "https://census.example/co-est2024.csv",
  populationAsOf: "2024-07-01T00:00:00.000Z",
  signaturesRequired,
  shareOfRegistered: 0.06,
  rank: 1,
  cheapestNeighbor: null,
  sourceUrl: "https://sos.example/sov.xlsx",
  retrievedAt: "2026-09-04T14:07:08.852Z",
});

const THRESHOLDS = [
  threshold("06097", "Sonoma County", 485_375, 19_746),
  threshold("06003", "Alpine County", 1_099, 62),
];

const SONOMA_BOARD = {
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

const NO_BOARD = (fips: string) => ({
  fips,
  loaded: false,
  seatCount: 0,
  districtLinesLoaded: false,
  members: [],
});

const NEXT_MEETING = {
  id: "mt-1",
  title: "Regular Meeting",
  body: "Board of Supervisors",
  scheduledAt: "2027-01-12T00:00:00.000Z",
  location: null,
  agendaUrl: "https://county.example/agenda",
};

const SONOMA_HOME = [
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
];

interface Body {
  query?: string;
  variables?: { fips?: string };
}

function answer(body: Body | null): unknown {
  const query = body?.query ?? "";
  if (query.includes("countyBoard(")) {
    const fips = body?.variables?.fips ?? "";
    return {
      countyBoard: fips === "06097" ? SONOMA_BOARD : NO_BOARD(fips),
    };
  }
  if (query.includes("upcomingMeetings(")) {
    const fips = body?.variables?.fips ?? "";
    return { upcomingMeetings: fips === "06097" ? [NEXT_MEETING] : [] };
  }
  if (query.includes("countyThresholds")) {
    return { countyThresholds: THRESHOLDS };
  }
  if (query.includes("myJurisdictions")) {
    return { myJurisdictions: SONOMA_HOME };
  }
  if (query.includes("myCountySupervisors")) {
    return { myCountySupervisors: [SONOMA_BOARD.members[4]] };
  }
  if (query.includes("representativesByDistricts")) {
    return { representativesByDistricts: [] };
  }
  return {};
}

async function mockApi(page: Page) {
  // No county outlines: the shape section has its own tests, and the page
  // must not depend on them. Read through the site's own route (#1503).
  await page.route("**/api/shapes/county", (route) =>
    route.fulfill({ status: 404, body: "" }),
  );
  await page.route("**/api", async (route) => {
    const body =
      route.request().method() === "POST"
        ? (route.request().postDataJSON() as Body | null)
        : null;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ data: answer(body) }),
    });
  });
}

async function signIn(page: Page) {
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
}

const sectionsInOrder = (page: Page) =>
  page.locator("[data-section]").evaluateAll((els) =>
    els
      .filter((el) => getComputedStyle(el).display !== "none")
      .map((el) => ({
        section: el.getAttribute("data-section"),
        top: el.getBoundingClientRect().top,
      }))
      .sort((a, b) => a.top - b.top)
      .map((s) => s.section),
  );

test.describe("County page (#1477), signed out", () => {
  test.beforeEach(async ({ page }) => {
    await mockApi(page);
  });

  test("holds still while its outline arrives after its record (#1111)", async ({
    page,
    browserName,
  }) => {
    test.skip(
      browserName !== "chromium",
      "layout-shift entries are Chromium-only",
    );
    await routeLateCountyShape(page, "06097", 800);
    await page.goto("/region/county/06097");
    await expect(page.locator('[data-section="shape"]')).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 1, name: "Sonoma County" }),
    ).toBeVisible();
    expect(await cumulativeLayoutShift(page)).toBeLessThan(MAX_LAYOUT_SHIFT);
  });

  test("opens any county from its URL, with its board and next meeting", async ({
    page,
  }) => {
    await page.goto("/region/county/06097");
    await expect(
      page.getByRole("heading", { level: 1, name: "Sonoma County" }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("region", { name: "How far your voice carries" })
        .getByText("Your next chance to be heard"),
    ).toBeVisible();
    const board = page.getByRole("region", { name: "The board: 5 seats" });
    await expect(board.getByRole("listitem")).toHaveCount(5);
    // Not your county: no Act band, whose tools stay with your own county.
    await expect(
      page.getByRole("region", { name: "What you can do" }),
    ).toHaveCount(0);
  });

  test("shows a county with no roster as its figures alone, with no empty sections", async ({
    page,
  }) => {
    await page.goto("/region/county/06003");
    await expect(
      page.getByRole("heading", { level: 1, name: "Alpine County" }),
    ).toBeVisible();
    // Without seats there are no residents per seat; what goes on the
    // ballot stands alone (#1553).
    await expect(page.locator("[data-section]")).toHaveCount(1);
    await expect(page.locator('[data-section="decisions"]')).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 2, name: "What goes on the ballot" }),
    ).toBeVisible();
    await expect(page.getByText(/The board/)).toHaveCount(0);
  });

  test("redirects the old addresses to the county's page (Q8)", async ({
    page,
  }) => {
    await page.goto("/region/county?fips=06003");
    await expect(page).toHaveURL(/\/region\/county\/06003/);
    await page.goto("/c/06097");
    await expect(page).toHaveURL(/\/region\/county\/06097/);
  });

  test("keeps a malformed code's page out of the index", async ({ page }) => {
    await page.goto("/region/county/sup-1");
    await expect(
      page.getByRole("heading", { level: 1, name: "County not found" }),
    ).toBeVisible();
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      /noindex/,
    );
  });

  test("says a code no county has isn't found", async ({ page }) => {
    await page.goto("/region/county/99999");
    await expect(
      page.getByRole("heading", { level: 1, name: "County not found" }),
    ).toBeVisible();
  });

  test("passes axe", async ({ page }) => {
    await page.goto("/region/county/06097");
    await expect(page.locator('[data-section="board"]')).toBeVisible();
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(results.violations).toEqual([]);
  });
});

test.describe("County page (#1477), signed in, living in Sonoma", () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page);
    await mockApi(page);
  });

  test("leads your own county with what you can do (R3)", async ({ page }) => {
    await page.goto("/region/county/06097");
    const act = page.getByRole("region", { name: "What you can do" });
    await expect(act).toBeVisible();
    await expect(act.getByText("Your board member")).toBeVisible();
    await expect(act.getByText("Lynda Hopkins")).toBeVisible();
    // The next meeting is beside how far your voice carries (#1553).
    await expect(
      page
        .getByRole("region", { name: "How far your voice carries" })
        .getByRole("link", { name: "Agenda" }),
    ).toBeVisible();
    expect((await sectionsInOrder(page))[0]).toBe("act");
  });

  test("shows another county without your Act band", async ({ page }) => {
    await page.goto("/region/county/06003");
    await expect(
      page.getByRole("heading", { level: 1, name: "Alpine County" }),
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: "What you can do" }),
    ).toHaveCount(0);
    await expect(page.locator("[data-section]")).toHaveCount(1);
  });

  test("lands on /region in your own county, with all counties a tap away (Q5)", async ({
    page,
  }) => {
    await page.goto("/region");
    await expect(page).toHaveURL(/\/region\/county\/06097$/);
    await page.getByRole("link", { name: "All counties" }).click();
    await expect(page).toHaveURL(/\/region\/counties$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Find your county" }),
    ).toBeVisible();
  });
});
