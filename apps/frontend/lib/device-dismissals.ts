/**
 * Notices a reader has dismissed, remembered on their own device (#1456).
 *
 * One key holding a comma-separated list, so each notice is a name rather
 * than a key of its own. Storage can be unavailable; reads then say "not
 * dismissed" and writes say they failed, and the caller keeps the
 * dismissal for the page's life instead.
 */

const DISMISSED_KEY = "op-dismissed-notices-v1";

/** The raw stored list, `""` when absent or unreadable. */
export function dismissedSnapshot(): string {
  try {
    return globalThis.localStorage?.getItem(DISMISSED_KEY) ?? "";
  } catch {
    return "";
  }
}

export function isDismissed(snapshot: string, name: string): boolean {
  return snapshot.split(",").includes(name);
}

/** Remember a dismissal. Returns false when storage refused. */
export function rememberDismissed(name: string): boolean {
  try {
    const names = new Set(dismissedSnapshot().split(",").filter(Boolean));
    names.add(name);
    globalThis.localStorage?.setItem(
      DISMISSED_KEY,
      Array.from(names).join(","),
    );
    return true;
  } catch {
    return false;
  }
}

/** For useSyncExternalStore: dismissals don't need live cross-tab updates. */
export const noDismissalSubscription = () => () => {};

/**
 * Unknown on the server and while hydrating. A notice that can't know yet
 * renders anyway and is hidden by CSS when dismissed (below); one that
 * waits for the browser instead pushes the page down once it appears.
 */
export const dismissedServerSnapshot = () => null;

/** The `<html>` attribute naming the dismissed notices, space-separated. */
export const DISMISSED_ATTRIBUTE = "data-dismissed";

/** The attribute a notice carries, so CSS can match it to a dismissal. */
export const NOTICE_ATTRIBUTE = "data-notice";

/**
 * Runs in `<head>` before first paint (#1111): copies the dismissed names
 * onto `<html>`, so a notice the server rendered is hidden by CSS from the
 * first frame rather than inserted after hydration, which moved every page
 * down for a first-time reader. Same approach as the theme's no-flash
 * script; each notice needs its rule in globals.css.
 */
export const dismissedNoFlashScript = `(function(){try{var d=localStorage.getItem('${DISMISSED_KEY}');if(d)document.documentElement.setAttribute('${DISMISSED_ATTRIBUTE}',d.split(',').join(' '));}catch(e){}})();`;
