/**
 * Every page names itself in the browser tab and in search results.
 *
 * A page with no title of its own falls back to the root layout's default,
 * which once read "OPUS - Civic Engagement Platform | Opus Populi": the
 * brand twice, on /region, /login, the settings pages and more. Each page,
 * or a layout between it and the root, now sets a title; this holds that
 * for pages added later. A page that only redirects never renders, so it
 * needs none.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const APP = join(__dirname, "..", "..", "app");

const SETS_TITLE =
  /export\s+(const\s+metadata\b[\s\S]*?\btitle\s*:|(async\s+)?function\s+generateMetadata\b)/;
const ONLY_REDIRECTS = /\b(permanentRedirect|redirect)\(/;

const read = (path: string): string =>
  existsSync(path) ? readFileSync(path, "utf8") : "";

function pages(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return pages(path);
    return name === "page.tsx" ? [dir] : [];
  });
}

/** A folder and each folder above it, up to (not including) the root. */
function ancestors(dir: string): string[] {
  const out: string[] = [];
  for (
    let d = dir;
    relative(APP, d) && !relative(APP, d).startsWith("..");
    d = join(d, "..")
  ) {
    out.push(d);
  }
  return out;
}

/** The page's own file, then each layout up to (not including) the root. */
function titled(dir: string): boolean {
  if (SETS_TITLE.test(read(join(dir, "page.tsx")))) return true;
  for (let d = dir; d !== APP; d = join(d, "..")) {
    if (SETS_TITLE.test(read(join(d, "layout.tsx")))) return true;
  }
  return false;
}

describe("page titles", () => {
  it("gives every page that renders a title of its own", () => {
    const untitled = pages(APP)
      .filter((dir) => dir !== APP)
      .filter((dir) => !ONLY_REDIRECTS.test(read(join(dir, "page.tsx"))))
      .filter((dir) => !titled(dir))
      .map((dir) => relative(APP, dir));
    expect(untitled).toEqual([]);
  });

  it("keeps the brand on pages beneath a layout that names its section", () => {
    // A plain string title on a layout ends the root's template below it:
    // /region/bills/<id> read "SB 1029: …" with no brand. Such a layout
    // uses sectionTitle(), which hands the template on.
    const above = new Set(
      pages(APP).flatMap((dir) => ancestors(join(dir, ".."))),
    );
    const plainAboveChildren = [...above]
      .filter((dir) =>
        /export\s+const\s+metadata[^=]*=\s*\{\s*title:\s*["'`]/.test(
          read(join(dir, "layout.tsx")),
        ),
      )
      .map((dir) => relative(APP, dir));
    expect(plainAboveChildren).toEqual([]);
  });

  it("names the brand once when a page sets no title", async () => {
    const { metadata } = (await import("@/app/layout")) as {
      metadata: { title: { default: string; template: string } };
    };
    expect(metadata.title.default).toBe("Opus Populi");
    expect(metadata.title.template).toBe("%s | Opus Populi");
  });
});
