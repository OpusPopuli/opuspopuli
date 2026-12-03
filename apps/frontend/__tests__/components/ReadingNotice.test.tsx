/**
 * "How to read this site", once (#962, #1456).
 */
import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { axe, toHaveNoViolations } from "jest-axe";
import { ReadingNotice } from "@/components/ReadingNotice";

expect.extend(toHaveNoViolations);

jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe("ReadingNotice", () => {
  beforeEach(() => {
    localStorage.clear();
    jest.restoreAllMocks();
  });

  it("says what kind of record this is: sources, AI, and automated links", () => {
    render(<ReadingNotice />);
    expect(
      screen.getByRole("complementary", { name: "readingNotice.title" }),
    ).toBeInTheDocument();
    for (const item of [
      "readingNotice.sources",
      "readingNotice.ai",
      "readingNotice.links",
    ]) {
      expect(screen.getByText(item)).toBeInTheDocument();
    }
    expect(
      screen.getByRole("link", { name: "readingNotice.more" }),
    ).toHaveAttribute("href", "/region/how-it-works");
  });

  it("is never a modal", () => {
    render(<ReadingNotice />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("is shown once: dismissed, it stays dismissed on this device", () => {
    const { unmount } = render(<ReadingNotice />);
    fireEvent.click(
      screen.getByRole("button", { name: "readingNotice.dismiss" }),
    );
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    unmount();

    render(<ReadingNotice />);
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  });

  it("still dismisses when storage refuses to remember", () => {
    jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    render(<ReadingNotice />);
    fireEvent.click(
      screen.getByRole("button", { name: "readingNotice.dismiss" }),
    );
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  });

  it("has no axe violations", async () => {
    const { container } = render(<ReadingNotice />);
    expect(await axe(container)).toHaveNoViolations();
  });
});

/**
 * #1111: the notice is in the server's HTML, so it never appears above a
 * page that has already drawn; a reader who dismissed it is hidden by CSS
 * from the first frame, before React knows.
 */
describe("ReadingNotice without layout shift (#1111)", () => {
  const { renderToString } =
    require("react-dom/server") as typeof import("react-dom/server");
  const { readFileSync } = require("node:fs") as typeof import("node:fs");
  const { join } = require("node:path") as typeof import("node:path");
  const dismissals =
    require("@/lib/device-dismissals") as typeof import("@/lib/device-dismissals");

  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute(dismissals.DISMISSED_ATTRIBUTE);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("is in the server's HTML, marked for the dismissal rule", () => {
    const html = renderToString(<ReadingNotice />);
    expect(html).toContain('data-notice="reading-notice"');
    expect(html).toContain("readingNotice.title");
    // Nothing to press until the page can act on it.
    expect(html).toMatch(/<button[^>]*class="[^"]*\binvisible\b/);
  });

  it("shows the dismiss button once the page can act on it", () => {
    render(<ReadingNotice />);
    expect(
      screen.getByRole("button", { name: "readingNotice.dismiss" }),
    ).not.toHaveClass("invisible");
  });

  const markHtml = () =>
    dismissals.markDismissedNotices(
      document.documentElement,
      "op-dismissed-notices-v1",
      dismissals.DISMISSED_ATTRIBUTE,
    );

  it("the head script names the reader's dismissals on <html>", () => {
    localStorage.setItem(
      "op-dismissed-notices-v1",
      "account-prompt:bill,reading-notice",
    );
    markHtml();
    expect(
      document.documentElement.getAttribute(dismissals.DISMISSED_ATTRIBUTE),
    ).toBe("account-prompt:bill reading-notice");
  });

  it("the head script leaves <html> alone with nothing dismissed or no storage", () => {
    markHtml();
    expect(
      document.documentElement.hasAttribute(dismissals.DISMISSED_ATTRIBUTE),
    ).toBe(false);

    jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    expect(markHtml).not.toThrow();
  });

  it("the head script is that function, called on <html> with the real key", () => {
    const script = dismissals.dismissedNoFlashScript;
    expect(script.startsWith("(function markDismissedNotices(")).toBe(true);
    expect(script).toMatch(
      /\)\(document\.documentElement,"op-dismissed-notices-v1","data-dismissed"\);$/,
    );
  });

  it("globals.css hides it once dismissed", () => {
    const css = readFileSync(join(__dirname, "../../app/globals.css"), "utf8");
    expect(css).toMatch(
      /html\[data-dismissed~="reading-notice"\]\s*\[data-notice="reading-notice"\]\s*\{\s*display:\s*none;/,
    );
  });
});
