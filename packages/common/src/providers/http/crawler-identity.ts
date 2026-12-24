/**
 * Who we say we are on every outbound request (#1601).
 *
 * Until this existed no fetch set a User-Agent, so every request went out as
 * Node's default, `node` — unidentifiable, uncontactable, and the first thing
 * bot protection refuses. Napa County's site, NetFile and the Clarity results
 * feed all turned us away.
 *
 * The answer is to be a crawler an operator can identify, verify and allow,
 * never one that passes itself off as a browser. So the identity names the
 * project and points at a page describing what we fetch and how to reach us.
 *
 * It is set once per process, on the global dispatcher, so every `fetch()` —
 * the scraping pipeline, API ingest, bulk download, boundary loaders,
 * geocoding — carries it without each call site having to remember. A caller
 * that sets its own User-Agent (the eval harness does) keeps it: only the
 * runtime's default is replaced.
 */

import { getGlobalDispatcher, setGlobalDispatcher } from "undici";
import type { Dispatcher } from "undici";

/**
 * Bump the version when what the crawler does changes in a way an operator
 * would care about (new kinds of fetch, a different rate), and say so on the
 * page it links to.
 */
export const CRAWLER_USER_AGENT =
  "OpusPopuliBot/1.0 (+https://opuspopuli.org/bot)";

/** What the runtime sends when nobody chose: Node's built-in fetch, npm undici. */
const RUNTIME_DEFAULTS = new Set(["node", "undici"]);

type HeaderPairs = [string, string][];

/** Normalise the three shapes undici passes headers in to name/value pairs. */
function toPairs(headers: Dispatcher.DispatchOptions["headers"]): HeaderPairs {
  if (!headers) return [];
  if (Array.isArray(headers)) {
    // Flat [name, value, name, value] (undici.request); never nested here.
    const flat = headers as unknown as string[];
    const pairs: HeaderPairs = [];
    for (let i = 0; i + 1 < flat.length; i += 2) {
      pairs.push([String(flat[i]), String(flat[i + 1])]);
    }
    return pairs;
  }
  if (typeof (headers as Iterable<unknown>)[Symbol.iterator] === "function") {
    return Array.from(
      headers as Iterable<[string, string | string[] | undefined]>,
      ([name, value]) => [String(name), String(value)],
    );
  }
  return Object.entries(headers as Record<string, unknown>)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => [name, String(value)]);
}

/** The headers with our identity, unless the caller chose its own. */
export function withCrawlerUserAgent(
  headers: Dispatcher.DispatchOptions["headers"],
  userAgent: string = CRAWLER_USER_AGENT,
): Record<string, string> {
  const pairs = toPairs(headers);
  const current = pairs.find(([name]) => name.toLowerCase() === "user-agent");
  if (current && !RUNTIME_DEFAULTS.has(current[1].trim().toLowerCase())) {
    return Object.fromEntries(pairs);
  }
  const rest = pairs.filter(([name]) => name.toLowerCase() !== "user-agent");
  return Object.fromEntries([...rest, ["user-agent", userAgent]]);
}

/** A dispatcher interceptor that stamps the identity on each request. */
export function crawlerIdentityInterceptor(
  userAgent: string = CRAWLER_USER_AGENT,
): Dispatcher.DispatcherComposeInterceptor {
  return (dispatch) => (opts, handler) =>
    dispatch(
      { ...opts, headers: withCrawlerUserAgent(opts.headers, userAgent) },
      handler,
    );
}

let installedUserAgent: string | null = null;
const identified = new WeakSet<Dispatcher>();

/**
 * `dispatcher` with the identity applied, once the process has installed one;
 * otherwise `dispatcher` itself. Used wherever a dispatcher is installed or
 * passed explicitly, so a connection pool set up after
 * {@link installCrawlerIdentity} keeps the identity rather than dropping it.
 */
export function identifyDispatcher<D extends Dispatcher>(
  dispatcher: D,
): Dispatcher {
  if (!installedUserAgent || identified.has(dispatcher)) return dispatcher;
  const composed = dispatcher.compose(
    crawlerIdentityInterceptor(installedUserAgent),
  );
  identified.add(composed);
  return composed;
}

/**
 * Give every outbound request in this process the crawler's identity. Call it
 * in each entry point, next to the structured logger; the order against
 * `setGlobalHttpPool` does not matter. Calling it again changes nothing.
 */
export function installCrawlerIdentity(
  userAgent: string = CRAWLER_USER_AGENT,
): void {
  installedUserAgent = userAgent;
  setGlobalDispatcher(identifyDispatcher(getGlobalDispatcher()));
}

/** Test seam: forget the installed identity. Does not touch the dispatcher. */
export function resetCrawlerIdentityForTests(): void {
  installedUserAgent = null;
}
