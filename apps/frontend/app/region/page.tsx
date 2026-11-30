import { RegionHome } from "./RegionHome";

/**
 * The region home (#1476). The county outlines are read in the browser, by
 * the statewide view, not here: the page is prerendered at build, so a read
 * here would run once in CI and freeze, and the reader's location is only
 * known in the browser anyway — the server's HTML is the loading state, never
 * the map.
 */
export default function RegionPage() {
  return <RegionHome />;
}
