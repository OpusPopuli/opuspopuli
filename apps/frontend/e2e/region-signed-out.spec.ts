import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * The civic record without an account (#1456).
 *
 * No auth session is set up anywhere in this file. Every test also checks
 * the requests the page sent: a signed-out page must never ask for an
 * account-only field, because the 401 would start a session refresh and,
 * for a returning reader with a stale session, a redirect to /login.
 */

/** Root fields the server guards that a region page could plausibly ask for. */
const ACCOUNT_ONLY = [
  "myJurisdictions",
  "myCountySupervisors",
  "myAddresses",
  "myProfile",
  "mySignalProfile",
  "myRankingFlags",
  "myBriefingSummary",
  "myBriefingSummaryResult",
  "personalizedImpact",
  "contactRepresentative",
  "representativeMailtoLink",
  "recordEvent",
  "updateMyProfile",
];

const COUNTY_ID = "8cc8fa26-7e97-42fa-b5eb-894a8801fff6";
const ASSEMBLY_ID = "6cdad604-cda5-41a5-8941-4b7d9e42e478";

const JURISDICTIONS = [
  {
    id: COUNTY_ID,
    fipsCode: "06097",
    ocdId: null,
    name: "Sonoma County",
    type: "COUNTY",
    level: "COUNTY",
    stateCode: "CA",
    parent: null,
  },
  {
    id: ASSEMBLY_ID,
    fipsCode: null,
    ocdId: null,
    name: "California State Assembly District 2",
    type: "STATE_ASSEMBLY_DISTRICT",
    level: "STATE",
    stateCode: "CA",
    parent: { id: "ca", name: "California", type: "STATE", level: "STATE" },
  },
];

const PROPOSITION = {
  id: "1",
  externalId: "prop-1",
  title: "Proposition 1: Test Measure",
  summary: "This is a test proposition summary.",
  status: "PENDING",
  electionDate: "2024-11-05T00:00:00Z",
  sourceUrl: "https://example.com/prop-1",
  createdAt: "2024-01-01T00:00:00Z",
  updatedAt: "2024-01-01T00:00:00Z",
};

/** Sonoma's threshold record: a located visitor lands on its page (#1477). */
const SONOMA_THRESHOLD = {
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

const ANSWERS: Array<[RegExp, () => unknown]> = [
  [/locateJurisdictions/, () => ({ locateJurisdictions: JURISDICTIONS })],
  [/jurisdictionsByIds/, () => ({ jurisdictionsByIds: JURISDICTIONS })],
  [/countySupervisorsAt/, () => ({ countySupervisorsAt: [] })],
  [/representativesByDistricts/, () => ({ representativesByDistricts: [] })],
  [/bills\(/, () => ({ bills: { items: [], total: 0, hasMore: false } })],
  [
    /countyBoard\(/,
    () => ({
      countyBoard: {
        fips: "06097",
        loaded: false,
        seatCount: 0,
        districtLinesLoaded: false,
        members: [],
      },
    }),
  ],
  [/upcomingMeetings\(/, () => ({ upcomingMeetings: [] })],
  [/countyThresholds/, () => ({ countyThresholds: [SONOMA_THRESHOLD] })],
  [/regionInfo/, () => ({ regionInfo: null })],
  [
    /petitionDocumentsForProposition/,
    () => ({ petitionDocumentsForProposition: [] }),
  ],
  [/proposition[\s(]/, () => ({ proposition: PROPOSITION })],
];

interface Sent {
  readonly operationName?: string;
  readonly query: string;
}

/** Mock the API, and keep every operation the page sent. */
async function mockApi(page: Page): Promise<Sent[]> {
  const sent: Sent[] = [];
  await page.route("**/api", async (route) => {
    const request = route.request();
    const body =
      request.method() === "POST"
        ? (request.postDataJSON() as Sent | null)
        : null;
    if (body?.query) sent.push(body);
    const match = ANSWERS.find(([pattern]) => pattern.test(body?.query ?? ""));
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ data: match ? match[1]() : {} }),
    });
  });
  return sent;
}

/** The account-only fields any sent operation asked for. */
function accountOnlyFieldsIn(sent: readonly Sent[]): string[] {
  return ACCOUNT_ONLY.filter((field) =>
    sent.some(({ query }) => new RegExp(`\\b${field}\\b`).test(query)),
  );
}

test.describe("Region without an account (#1456)", () => {
  let sent: Sent[];

  test.beforeEach(async ({ page }) => {
    sent = await mockApi(page);
  });

  test.afterEach(() => {
    expect(accountOnlyFieldsIn(sent)).toEqual([]);
  });

  test("the where-flow is accessible at each step (#1479)", async ({
    page,
  }) => {
    const check = async () => {
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(results.violations).toEqual([]);
    };
    await page.goto("/region/where");
    await expect(
      page.getByRole("button", { name: "Sonoma County" }),
    ).toBeVisible();
    await check();
    await page.getByRole("button", { name: "Sonoma County" }).click();
    await expect(page.getByLabel("Street address")).toBeVisible();
    await check();
    await page.getByRole("button", { name: "Skip this step" }).click();
    await expect(
      page.getByRole("link", { name: "Go to Sonoma County" }),
    ).toBeVisible();
    await check();
  });

  test("opens the region instead of sending the visitor to sign in", async ({
    page,
  }) => {
    await page.goto("/region");
    await expect(page).toHaveURL(/\/region$/);
    await expect(
      page.getByText(/Choose your county to see its board/),
    ).toBeVisible();
  });

  test("walks 'Where do you live?' with the keyboard alone, keeping only codes and ids (#1479)", async ({
    page,
    browserName,
  }) => {
    // WebKit's Tab skips links unless the OS says otherwise; Alt+Tab is
    // its keyboard-only path through them.
    const tab = browserName === "webkit" ? "Alt+Tab" : "Tab";
    // Back up the page with Shift+Tab, as a keyboard user reaches the header
    // from further down: Firefox's Tab leaves the page for the browser's own
    // toolbar at the end rather than wrapping round to the top.
    const tabTo = async (
      target: ReturnType<Page["locator"]>,
      direction: "forward" | "back" = "forward",
    ) => {
      const key = direction === "back" ? `Shift+${tab}` : tab;
      for (let i = 0; i < 60; i += 1) {
        if (await target.evaluate((el) => el === document.activeElement)) {
          return;
        }
        await page.keyboard.press(key);
      }
      throw new Error(`never reached by ${key}`);
    };

    await page.goto("/region/where");
    // The region layout's one <main> (#1111), so the header's chip never
    // answers for a name used below.
    const main = page.getByRole("main");

    // Step 1: the county, from the searchable list.
    await expect(main.getByText("Step 1 of 3")).toBeVisible();
    const search = main.getByLabel("Search counties");
    await tabTo(search);
    await page.keyboard.type("sono");
    const sonoma = main.getByRole("button", { name: "Sonoma County" });
    await tabTo(sonoma);
    await page.keyboard.press("Enter");

    // Step 2: the address, used once. Its heading takes focus.
    const step2 = main.getByRole("heading", {
      level: 1,
      name: "Your districts (optional)",
    });
    await expect(step2).toBeFocused();
    expect(
      await page.evaluate(() => localStorage.getItem("op-visitor-county-v1")),
    ).toBe("06097");
    await tabTo(main.getByLabel("Street address"));
    await page.keyboard.type("1315 10th St");
    await tabTo(main.getByLabel("City"));
    await page.keyboard.type("Sacramento");
    await tabTo(main.getByLabel("ZIP code"));
    await page.keyboard.type("95814");
    await page.keyboard.press("Enter");

    // Step 3: the districts, and the way to the county.
    await expect(
      main.getByRole("heading", { level: 1, name: "Your districts" }),
    ).toBeFocused();
    await expect(
      main.getByText("California State Assembly District 2"),
    ).toBeVisible();
    await tabTo(main.getByRole("link", { name: "Go to Sonoma County" }));
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/region\/county\/06097$/);

    // Only the county's code and the district ids were written down.
    const stored = await page.evaluate(() => ({ ...localStorage }));
    expect(stored["op-visitor-county-v1"]).toBe("06097");
    expect(JSON.parse(stored["op-visitor-jurisdictions-v1"] ?? "[]")).toEqual([
      COUNTY_ID,
      ASSEMBLY_ID,
    ]);
    expect(JSON.stringify(stored)).not.toContain("1315 10th St");
    expect(await page.context().cookies()).toEqual([]);

    // And Clear, from the header chip, by keyboard: on a phone it's in the
    // menu, which opens from its button.
    const menu = page.getByRole("button", { name: "Open menu" });
    // Asked once, before the menu opens: opening it may rename the button.
    const onPhone = await menu.isVisible();
    if (onPhone) {
      await tabTo(menu, "back");
      await page.keyboard.press("Enter");
    }
    const chip = page
      .getByRole("button", { name: "Your county: Sonoma County" })
      .locator("visible=true");
    // On a phone the chip follows the menu button just opened; on a desktop
    // it is above in the header.
    await tabTo(chip, onPhone ? "forward" : "back");
    await page.keyboard.press("Enter");
    await expect(chip).toHaveAttribute("aria-expanded", "true");
    await tabTo(page.getByRole("button", { name: "Clear location" }));
    await page.keyboard.press("Enter");
    await expect(
      page
        .getByRole("link", { name: "Where do you live?" })
        .locator("visible=true"),
    ).toBeFocused();
    const after = await page.evaluate(() => ({ ...localStorage }));
    expect(after["op-visitor-county-v1"]).toBeUndefined();
    expect(after["op-visitor-jurisdictions-v1"]).toBeUndefined();
  });

  test("restores a location on return, and forgets it all from the header chip", async ({
    page,
  }) => {
    await page.goto("/region/where");
    await page.getByRole("button", { name: "Sonoma County" }).click();
    await page.getByLabel("Street address").fill("1315 10th St");
    await page.getByLabel("City").fill("Sacramento");
    await page.getByLabel("ZIP code").fill("95814");
    await page.getByRole("button", { name: "Find my districts" }).click();
    await page.getByRole("link", { name: "Go to Sonoma County" }).click();
    await expect(page).toHaveURL(/\/region\/county\/06097$/);

    // A returning visitor gets the same districts back from the ids, and
    // /region opens their county (Q5). The page sends them on before it
    // finishes loading, so wait only for the request to be answered.
    await page.goto("/region", { waitUntil: "commit" });
    await expect(page).toHaveURL(/\/region\/county\/06097$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Sonoma County" }),
    ).toBeVisible();

    // The chip sits in the phone menu on a small screen.
    const menu = page.getByRole("button", { name: "Open menu" });
    if (await menu.isVisible()) await menu.click();
    const chip = page
      .locator("header")
      .getByRole("button", { name: "Your county: Sonoma County" })
      .locator("visible=true");
    await chip.click();
    await page
      .locator("header")
      .getByRole("button", { name: "Clear location" })
      .click();
    await expect(
      page
        .locator("header")
        .getByRole("link", { name: "Where do you live?" })
        .locator("visible=true"),
    ).toBeFocused();

    const stored = await page.evaluate(() => ({ ...localStorage }));
    expect(stored["op-visitor-county-v1"]).toBeUndefined();
    expect(stored["op-visitor-jurisdictions-v1"]).toBeUndefined();
    // Nothing derived from the location survives in the persisted Apollo
    // cache either: no districts, no legislators looked up by them.
    for (const field of [
      "representativesByDistricts(",
      "jurisdictionsByIds(",
      "countySupervisorsAt(",
      "locateJurisdictions(",
    ]) {
      expect(JSON.stringify(stored)).not.toContain(field);
    }
    // And /region no longer opens a county.
    await page.goto("/region");
    await expect(page).toHaveURL(/\/region$/);
  });

  test("invites an account on a proposition, without blocking it", async ({
    page,
  }) => {
    await page.goto("/region/propositions/1");
    await expect(
      page.getByRole("heading", { name: /Proposition 1: Test Measure/ }),
    ).toBeVisible();
    const prompt = page.getByRole("complementary", {
      name: "What does this mean for you?",
    });
    await expect(prompt).toBeVisible();
    await prompt.getByRole("button", { name: "Not now" }).click();
    await expect(prompt).toBeHidden();
  });

  test("offers the way in from the header, with no state-only links (#1480)", async ({
    page,
  }) => {
    await page.goto("/");
    const header = page.locator("header").first();
    // On a phone the items sit in a collapsed menu, as a reader would find
    // them: open it first. On desktop the button is hidden and they show.
    const menu = page.getByRole("button", { name: "Open menu" });
    if (await menu.isVisible()) await menu.click();
    // The location chip works off the region pages too.
    await expect(
      header
        .getByRole("link", { name: "Where do you live?" })
        .locator("visible=true"),
    ).toHaveAttribute("href", "/region/where");
    await expect(
      header.getByRole("link", { name: "Create account" }).first(),
    ).toHaveAttribute("href", "/register");
    for (const href of [
      "/region/propositions",
      "/region/bills",
      "/region/legislative-committees",
      "/region/federal",
    ]) {
      await expect(header.locator(`a[href="${href}"]`)).toHaveCount(0);
    }
  });

  test("is accessible in Spanish, header included (#1480)", async ({
    page,
  }) => {
    await page.goto("/region");
    // Switched as a visitor would, from the header's EN/ES; on a phone it
    // is in the menu.
    const menu = page.getByRole("button", { name: "Open menu" });
    if (await menu.isVisible()) await menu.click();
    await page
      .locator("header label")
      .filter({ hasText: /^ES$/ })
      .locator("visible=true")
      .click();
    await expect(
      page
        .locator("header")
        .getByRole("link", { name: "¿Dónde vives?" })
        .locator("visible=true"),
    ).toBeVisible();
    // The toggle fades between its states: let it finish, or axe samples a
    // colour halfway through and reports contrast that no reader sees.
    await page.waitForFunction(() =>
      document.getAnimations().every((a) => !(a instanceof CSSTransition)),
    );
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(results.violations).toEqual([]);
  });

  test("is accessible signed out", async ({ page }) => {
    await page.goto("/region");
    await expect(
      page.getByText(/Choose your county to see its board/),
    ).toBeVisible();
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag22aa"])
      .analyze();
    expect(results.violations).toEqual([]);
  });
});
