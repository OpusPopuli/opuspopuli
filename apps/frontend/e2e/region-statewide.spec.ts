import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * The statewide county page (#1476): a reader with no county opens one by
 * the map or by the keyboard, and no step needs the map.
 *
 * Signed out, no stored location. The API and the published county outlines
 * are both mocked; the page reads the outlines in the browser.
 */

const county = (fips: string, name: string, signaturesRequired: number) => ({
  fips,
  name,
  gubernatorialVotes: signaturesRequired * 10,
  gubernatorialYear: 2022,
  registeredVoters: signaturesRequired * 20,
  population: signaturesRequired * 40,
  populationSource: "https://example.gov/population.csv",
  populationAsOf: "2025-07-01T00:00:00.000Z",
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

/**
 * `delayMs` holds every response back, so the loading states paint before
 * what replaces them, as on a real connection.
 */
async function mockBackends(page: Page, delayMs = 0) {
  const wait = () => new Promise((done) => setTimeout(done, delayMs));
  await page.route("**/api", async (route) => {
    await wait();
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
  await page.route("**/shapes/manifest.json", async (route) => {
    await wait();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        schema: 1,
        version: VERSION,
        publishedAt: "2026-11-27T00:00:00Z",
        region: { COUNTY: `${VERSION}/region-COUNTY.json` },
        counties: {},
      }),
    });
  });
  await page.route(`**/shapes/${VERSION}/region-COUNTY.json`, async (route) => {
    await wait();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(REGION_SHAPES),
    });
  });
}

/** The page's cumulative layout shift so far, from the browser's own record. */
async function layoutShift(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((done) => {
        let total = 0;
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries() as unknown as {
            value: number;
            hadRecentInput: boolean;
          }[]) {
            if (!entry.hadRecentInput) total += entry.value;
          }
        }).observe({ type: "layout-shift", buffered: true });
        setTimeout(() => done(total), 100);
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
    await expect(page).toHaveURL(/\/region\/county\/06113$/);
  });

  test("opens a county from the map", async ({ page }) => {
    await page.goto("/region");
    // The outlines are read in the browser, from the mocked files: three
    // large squares, so a click or tap opens directly in every project.
    const sonoma = page.locator(
      '[data-testid="statewide-map"] [data-fips="06097"]',
    );
    await expect(sonoma).toBeVisible();
    await sonoma.click();
    await expect(page).toHaveURL(/\/region\/county\/06097$/);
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

/**
 * #1111: nothing moves as the page fills in. The server's HTML is a loading
 * state, so the reading notice, the map's box and the footer all have to be
 * where they'll stay before the counties and outlines arrive. The outlines
 * here are three times as wide as they are tall, nothing like the box.
 */
test.describe("Statewide county page holds still (#1111)", () => {
  // The Layout Instability API is Chromium's.
  test.skip(
    ({ browserName }) => browserName !== "chromium",
    "layout-shift entries are Chromium-only",
  );

  for (const dismissed of [false, true]) {
    test(`shifts less than 0.1 as it loads, notice ${dismissed ? "dismissed" : "shown"}`, async ({
      page,
    }) => {
      await mockBackends(page, 400);
      if (dismissed) {
        await page.addInitScript(() =>
          localStorage.setItem("op-dismissed-notices-v1", "reading-notice"),
        );
      }
      await page.goto("/region");
      await expect(page.getByTestId("county-list")).toBeVisible();
      await expect(page.getByTestId("statewide-map")).toBeVisible();
      await expect(
        page.getByRole("complementary", { name: /How to read this site/i }),
      ).toHaveCount(dismissed ? 0 : 1);
      expect(await layoutShift(page)).toBeLessThan(0.1);
    });
  }
});
