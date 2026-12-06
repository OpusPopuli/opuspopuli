import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import {
  MAX_LAYOUT_SHIFT,
  cumulativeLayoutShift,
  routeLateRegionShapes,
} from "./utils/test-helpers";

/**
 * The level strip, State ‹ County › City & town (#1478): keyboard-operable,
 * on the county, state and city views. Signed out; the API is mocked and the
 * county outlines refused (the shape has its own tests).
 */

const SONOMA = {
  fips: "06097",
  name: "Sonoma County",
  gubernatorialVotes: 197_460,
  gubernatorialYear: 2022,
  registeredVoters: 330_000,
  population: 485_375,
  populationSource: "https://census.example/co-est2024.csv",
  populationAsOf: "2024-07-01T00:00:00.000Z",
  signaturesRequired: 19_746,
  shareOfRegistered: 0.06,
  rank: 50,
  cheapestNeighbor: null,
  sourceUrl: "https://sos.example/sov.xlsx",
  retrievedAt: "2026-09-04T14:07:08.852Z",
};

function answer(query: string): unknown {
  if (query.includes("countyBoard(")) {
    return {
      countyBoard: {
        fips: "06097",
        loaded: false,
        seatCount: 0,
        districtLinesLoaded: false,
        members: [],
      },
    };
  }
  if (query.includes("upcomingMeetings(")) return { upcomingMeetings: [] };
  if (query.includes("countyThresholds")) return { countyThresholds: [SONOMA] };
  if (query.includes("regionInfo")) {
    return {
      regionInfo: {
        id: "california",
        name: "California",
        description: "A test region",
        timezone: "America/Los_Angeles",
        dataSourceUrls: ["https://example.com/data"],
        supportedDataTypes: ["PROPOSITIONS", "MEETINGS", "REPRESENTATIVES"],
        civics: null,
      },
    };
  }
  if (query.includes("bills(")) {
    return { bills: { items: [], total: 0, hasMore: false } };
  }
  if (query.includes("propositions(")) {
    return { propositions: { items: [], total: 0, hasMore: false } };
  }
  return {};
}

async function mockApi(page: Page) {
  await page.route("**/api/shapes/county", (route) =>
    route.fulfill({ status: 404, body: "" }),
  );
  await page.route("**/shapes/manifest.json", (route) =>
    route.fulfill({ status: 404, body: "" }),
  );
  await page.route("**/api", async (route) => {
    const body =
      route.request().method() === "POST"
        ? (route.request().postDataJSON() as { query?: string } | null)
        : null;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ data: answer(body?.query ?? "") }),
    });
  });
}

test.describe("Level strip (#1478)", () => {
  test.beforeEach(async ({ page }) => {
    await mockApi(page);
  });

  test("goes up to the state and down to the city by keyboard alone", async ({
    page,
  }) => {
    await page.goto("/region/county/06097");
    const strip = page.getByRole("navigation", {
      name: "Levels of government",
    });
    await expect(strip.locator('[aria-current="page"]')).toContainText(
      "Sonoma County",
    );

    await strip.getByRole("link", { name: /State/ }).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/region\/state$/);
    // Focus follows the reader to the new view's heading (decision 5).
    await expect(
      page.getByRole("heading", { level: 1, name: "California" }),
    ).toBeFocused();

    await page
      .getByRole("navigation", { name: "Levels of government" })
      .getByRole("link", { name: /City & town/ })
      .focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/region\/city$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "City & town" }),
    ).toBeFocused();
    await expect(page.getByText("Coming later.")).toBeVisible();
  });

  test("holds still while the state's outline arrives (#1111)", async ({
    page,
    browserName,
  }) => {
    test.skip(
      browserName !== "chromium",
      "layout-shift entries are Chromium-only",
    );
    await routeLateRegionShapes(page, 800);
    await page.goto("/region/state");
    await expect(page.getByTestId("shapes")).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 1, name: "California" }),
    ).toBeVisible();
    expect(await cumulativeLayoutShift(page)).toBeLessThan(MAX_LAYOUT_SHIFT);
  });

  test("opens the state view to a reader with no location", async ({
    page,
  }) => {
    await page.goto("/region/state");
    await expect(
      page.getByRole("heading", { level: 1, name: "California" }),
    ).toBeVisible();
    await expect(
      page.locator('a[href="/region/propositions"]').first(),
    ).toBeVisible();
  });

  for (const path of ["/region/state", "/region/city"]) {
    test(`${path} passes axe`, async ({ page }) => {
      await page.goto(path);
      await expect(
        page.getByRole("navigation", { name: "Levels of government" }),
      ).toBeVisible();
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(results.violations).toEqual([]);
    });
  }
});
