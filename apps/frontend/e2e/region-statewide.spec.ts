import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * The statewide county page (#1476): a reader with no county opens one by
 * the map or by the keyboard, and no step needs the map.
 *
 * Signed out, no stored location. The API is mocked; the county outlines
 * are too, for when the server's own read of them isn't available (CI) and
 * the browser reads them instead.
 */

const county = (fips: string, name: string, signaturesRequired: number) => ({
  fips,
  name,
  gubernatorialVotes: signaturesRequired * 10,
  gubernatorialYear: 2022,
  registeredVoters: signaturesRequired * 20,
  population: signaturesRequired * 40,
  signaturesRequired,
  shareOfRegistered: 0.05,
  rank: 1,
  cheapestNeighbor: null,
  sourceUrl: "https://example.gov/statement-of-vote.xlsx",
  retrievedAt: "2026-09-04T14:07:08.852Z",
});

const COUNTIES = [
  county("06097", "Sonoma County", 24103),
  county("06003", "Alpine County", 62),
  county("06113", "Yolo County", 5300),
];

const VERSION = "0123456789abcdef";

const REGION_SHAPES = {
  viewBox: [0, 0, 300, 100],
  shapes: COUNTIES.map((c, i) => ({
    jurisdictionId: `j-${c.fips}`,
    fipsCode: c.fips,
    name: c.name,
    type: "COUNTY",
    // Three 90-unit squares side by side: big enough to click in any project.
    path: `M${i * 100} 0h90v90h-90Z`,
    insetPath: null,
    source: {
      name: "County boundaries",
      url: "https://example.gov/counties",
      retrievedAt: "2026-11-27T00:00:00Z",
    },
  })),
};

async function mockBackends(page: Page) {
  await page.route("**/api", async (route) => {
    const body =
      route.request().method() === "POST"
        ? (route.request().postDataJSON() as { query?: string } | null)
        : null;
    const data = /countyThresholds/.test(body?.query ?? "")
      ? { countyThresholds: COUNTIES }
      : {};
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ data }),
    });
  });
  await page.route("**/shapes/manifest.json", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        schema: 1,
        version: VERSION,
        publishedAt: "2026-11-27T00:00:00Z",
        region: { COUNTY: `${VERSION}/region-COUNTY.json` },
        counties: {},
      }),
    }),
  );
  await page.route(`**/shapes/${VERSION}/region-COUNTY.json`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(REGION_SHAPES),
    }),
  );
}

test.describe("Statewide county page (#1476)", () => {
  test.beforeEach(async ({ page }) => {
    await mockBackends(page);
  });

  test("lists every county, and the search narrows it", async ({ page }) => {
    await page.goto("/region");
    await expect(
      page.getByRole("heading", { level: 1, name: "Find your county" }),
    ).toBeVisible();
    const list = page.getByTestId("county-list");
    await expect(list.getByRole("link")).toHaveCount(3);

    await page.getByLabel("Search counties").fill("son");
    await expect(list.getByRole("link")).toHaveText(["Sonoma County"]);
    await expect(page.getByTestId("county-count")).toHaveText("1 county");
  });

  test("opens a county from the keyboard alone", async ({
    page,
    browserName,
  }) => {
    await page.goto("/region");
    await page.getByLabel("Search counties").fill("yolo");
    // Safari's Tab skips links by default; its keyboard users reach them
    // with Option-Tab.
    await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
    const link = page.getByTestId("county-list").getByRole("link", {
      name: "Yolo County",
    });
    await expect(link).toBeFocused();
    // Moving to a county previews it.
    await expect(page.getByTestId("county-preview")).toContainText("5,300");

    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/region\/county\?fips=06113$/);
  });

  test("opens a county from the map", async ({ page }) => {
    await page.goto("/region");
    const sonoma = page.locator(
      '[data-testid="statewide-map"] [data-fips="06097"]',
    );
    await expect(sonoma).toBeVisible();
    await sonoma.click();
    // A tap on a county drawn smaller than a finger previews it instead
    // (Q1); on a phone that depends on the real outlines' size. Either way
    // one more step at most opens it.
    const opened = /\/region\/county\?fips=06097$/;
    await page.waitForURL(opened, { timeout: 2000 }).catch(async () => {
      await page
        .getByTestId("county-preview")
        .getByRole("link", { name: "Open Sonoma County" })
        .click();
    });
    await expect(page).toHaveURL(opened);
  });

  test("passes axe", async ({ page }) => {
    await page.goto("/region");
    await expect(page.getByTestId("county-list")).toBeVisible();
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(results.violations).toEqual([]);
  });
});
