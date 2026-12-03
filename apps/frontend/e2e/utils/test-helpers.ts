/**
 * E2E Test Utilities
 *
 * Shared helpers for Playwright tests to reduce duplication
 * and ensure consistent patterns across test files.
 */
import { Page, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * Mock user data for authentication tests
 * Structure must match User type from auth-context.tsx
 */
export const mockUser = {
  id: "test-user-id",
  email: "test@example.com",
  roles: ["user"],
  department: undefined,
  clearance: undefined,
};

/**
 * Mock authentication response
 */
export const mockAuthResponse = {
  user: mockUser,
  accessToken: "mock-access-token",
  refreshToken: "mock-refresh-token",
};

/**
 * Check accessibility and return violations
 * Uses WCAG 2.2 AA standards
 */
export async function checkAccessibility(
  page: Page,
  options?: { includedImpacts?: string[] },
) {
  const accessibilityScanResults = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();

  let violations = accessibilityScanResults.violations;
  if (options?.includedImpacts) {
    violations = violations.filter((v) =>
      options.includedImpacts!.includes(v.impact || ""),
    );
  }

  if (violations.length > 0) {
    const violationMessages = violations.map((v) => {
      const nodes = v.nodes
        .map((n) => `  - ${n.html}\n    Fix: ${n.failureSummary}`)
        .join("\n");
      return `${v.id} (${v.impact}): ${v.help}\n${nodes}`;
    });
    console.error(
      "Accessibility violations found:\n" + violationMessages.join("\n\n"),
    );
  }

  return violations;
}

/**
 * Mock GraphQL API responses
 * Routes both /api and /graphql endpoints to handle different environments:
 * - Local dev: uses /api (default from apollo-client.ts)
 * - CI: uses /graphql (set via NEXT_PUBLIC_GRAPHQL_URL)
 */
export async function mockGraphQL(
  page: Page,
  handlers: Record<string, unknown>,
) {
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

    for (const [queryMatch, response] of Object.entries(handlers)) {
      if (postData?.query?.includes(queryMatch)) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ data: response }),
        });
        return;
      }
    }

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ data: {} }),
    });
  });
}

/**
 * Mock GraphQL error response
 */
export async function mockGraphQLError(
  page: Page,
  queryMatch: string,
  errorMessage: string,
) {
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

    if (postData?.query?.includes(queryMatch)) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          errors: [{ message: errorMessage }],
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
}

/**
 * Wait for loading skeleton to disappear
 */
export async function waitForContentLoaded(page: Page) {
  await expect(page.locator(".animate-pulse")).toHaveCount(0, {
    timeout: 5000,
  });
}

/**
 * Set up authenticated session via localStorage
 * Use this for tests requiring authentication
 * Key must match USER_KEY from auth-context.tsx ("auth_user")
 *
 * IMPORTANT: This uses addInitScript which runs BEFORE any page JavaScript,
 * ensuring auth is set before React hydration and auth context checks.
 * Must be called BEFORE page.goto().
 */
export async function setupAuthSession(page: Page, user = mockUser) {
  await page.addInitScript((userData) => {
    localStorage.setItem("auth_user", JSON.stringify(userData));
  }, user);

  // Install a catch-all GraphQL mock so pages that run authenticated
  // queries don't accidentally hit the real backend and 403 — which,
  // since #610 shipped, correctly triggers a redirect to /login and
  // breaks unrelated assertions.
  //
  // Tests that need specific query responses can still call
  // mockGraphQL() or mockGraphQLError() afterwards; Playwright routes
  // are LIFO, so later-registered handlers intercept first. The
  // catch-all below only runs if no test-specific handler matched.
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
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ data: {} }),
    });
  });
}

/**
 * Clear authentication state
 */
export async function clearAuthSession(page: Page) {
  await page.evaluate(() => {
    localStorage.removeItem("auth_user");
    localStorage.removeItem("accessToken");
  });
}

/**
 * Test keyboard navigation - verify focus moves correctly
 */
export async function testKeyboardFocus(page: Page) {
  await page.keyboard.press("Tab");

  const focusedElement = await page.evaluate(() => {
    const el = document.activeElement;
    if (!el) return null;
    const styles = globalThis.getComputedStyle(el);
    return {
      tagName: el.tagName,
      outline: styles.outline,
      boxShadow: styles.boxShadow,
    };
  });

  expect(focusedElement?.tagName).toBeTruthy();
  return focusedElement;
}

/**
 * Viewport sizes for responsive testing
 */
export const viewports = {
  mobile: { width: 375, height: 667 },
  tablet: { width: 768, height: 1024 },
  desktop: { width: 1280, height: 720 },
} as const;

/**
 * Playwright projects whose viewport sits below Tailwind's `md` (768px).
 *
 * The Header renders its desktop nav — and with it `HeaderSearch`, the only
 * `role="combobox"` in the app — inside `hidden md:flex`. Below that
 * breakpoint the nav collapses to a hamburger, so a spec that drives the
 * header typeahead has to skip these projects or it waits the full 30s
 * auto-wait for an element that is absent by design.
 */
export const MOBILE_PROJECTS = ["mobile-chrome", "mobile-safari"];

/**
 * Test responsive layout at different viewports
 */
export async function testResponsive(
  page: Page,
  url: string,
  expectations: (page: Page, viewport: string) => Promise<void>,
) {
  for (const [name, size] of Object.entries(viewports)) {
    await page.setViewportSize(size);
    await page.goto(url);
    await expectations(page, name);
  }
}

/**
 * The page's cumulative layout shift so far, from the browser's own record
 * (#1111). Chromium only: the Layout Instability API isn't in WebKit or
 * Firefox, so callers skip there.
 */
export async function cumulativeLayoutShift(page: Page): Promise<number> {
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

/**
 * The most a region page may move while it fills in (#1111). Under Google's
 * 0.1 "good" by a margin, so a notice or map inserted after paint fails it;
 * above the ~0.02 the header's location chip still costs on desktop.
 */
export const MAX_LAYOUT_SHIFT = 0.05;

const SHAPE_SOURCE = {
  name: "Example boundaries",
  url: "https://example.gov/boundaries",
  retrievedAt: "2026-11-27T00:00:00Z",
};

/**
 * Serve the published region outlines `delayMs` late: three squares in a
 * frame three times as wide as it is tall, nothing like any one region.
 */
export async function routeLateRegionShapes(page: Page, delayMs: number) {
  const version = "fedcba9876543210";
  const late = () => new Promise((done) => setTimeout(done, delayMs));
  await page.route("**/shapes/manifest.json", async (route) => {
    await late();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        schema: 1,
        version,
        publishedAt: "2026-11-27T00:00:00Z",
        region: { COUNTY: `${version}/region-COUNTY.json` },
        counties: {},
      }),
    });
  });
  await page.route(`**/shapes/${version}/region-COUNTY.json`, async (route) => {
    await late();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        viewBox: [0, 0, 300, 100],
        shapes: [0, 1, 2].map((i) => ({
          jurisdictionId: `late-${i}`,
          fipsCode: `9900${i}`,
          name: `County ${i}`,
          type: "COUNTY",
          path: `M${i * 100} 0h90v90h-90Z`,
          insetPath: null,
          source: SHAPE_SOURCE,
        })),
      }),
    });
  });
}

/** Serve a county's outline `delayMs` late, after the page's own data. */
export async function routeLateCountyShape(
  page: Page,
  fips: string,
  delayMs: number,
) {
  await page.route("**/api/shapes/county", async (route) => {
    await new Promise((done) => setTimeout(done, delayMs));
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        fips,
        viewBox: [0, 0, 100, 160],
        outline: {
          jurisdictionId: `county-${fips}`,
          fipsCode: fips,
          name: "County",
          type: "COUNTY",
          path: "M0 0h100v160h-100Z",
          insetPath: null,
          source: SHAPE_SOURCE,
        },
        districts: [],
        inset: null,
        fit: null,
      }),
    });
  });
}
