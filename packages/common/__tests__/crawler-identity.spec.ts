import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  Agent,
  fetch as undiciFetch,
  getGlobalDispatcher,
  setGlobalDispatcher,
} from "undici";
import type { Dispatcher } from "undici";
import {
  CRAWLER_USER_AGENT,
  installCrawlerIdentity,
  resetCrawlerIdentityForTests,
  withCrawlerUserAgent,
} from "../src/providers/http/crawler-identity";
import {
  HttpPoolManager,
  destroySharedHttpPool,
  setGlobalHttpPool,
} from "../src/providers/http/http-pool";

/**
 * #1601: every outbound request says who we are. Until this, none set a
 * User-Agent, so each went out as Node's default `node` — the first thing
 * bot protection refuses.
 */
describe("crawler identity (#1601)", () => {
  describe("withCrawlerUserAgent", () => {
    it.each([
      ["missing", { accept: "*/*" }],
      ["Node's default", { "user-agent": "node" }],
      ["undici's default", { "User-Agent": "undici" }],
      ["no headers at all", undefined],
    ])("sets ours when the User-Agent is %s", (_case, headers) => {
      const result = withCrawlerUserAgent(headers);
      expect(result["user-agent"]).toBe(CRAWLER_USER_AGENT);
      expect(
        Object.keys(result).filter((k) => k.toLowerCase() === "user-agent"),
      ).toHaveLength(1);
    });

    it("keeps a User-Agent the caller chose", () => {
      expect(
        withCrawlerUserAgent({ "user-agent": "opuspopuli-eval-harness" })[
          "user-agent"
        ],
      ).toBe("opuspopuli-eval-harness");
    });

    it("reads flat header arrays (undici.request) and keeps the others", () => {
      expect(
        withCrawlerUserAgent([
          "accept",
          "application/json",
          "user-agent",
          "node",
        ] as unknown as Dispatcher.DispatchOptions["headers"]),
      ).toEqual({
        accept: "application/json",
        "user-agent": CRAWLER_USER_AGENT,
      });
    });
  });

  describe("on real requests", () => {
    let server: http.Server;
    let url: string;
    let seen: (string | undefined)[];
    let original: Dispatcher;

    beforeAll(async () => {
      server = http.createServer((req, res) => {
        seen.push(req.headers["user-agent"]);
        res.end("ok");
      });
      await new Promise<void>((resolve) => server.listen(0, resolve));
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    beforeEach(() => {
      seen = [];
      original = getGlobalDispatcher();
      setGlobalDispatcher(new Agent());
    });

    afterEach(async () => {
      resetCrawlerIdentityForTests();
      setGlobalDispatcher(original);
      await destroySharedHttpPool();
    });

    /**
     * undici's fetch, not the global one: Jest runs each file in its own
     * realm, and Node's built-in fetch reads the dispatcher from the outer
     * realm's global, out of this test's reach. Both read the same
     * dispatcher in a real process; that path is checked end to end on UAT.
     */
    const get = async (init?: Parameters<typeof undiciFetch>[1]) => {
      await (await undiciFetch(url, init)).text();
    };

    it("sends the runtime's default before it is installed — the problem", async () => {
      await get();
      expect(seen).toEqual(["undici"]);
    });

    it("identifies every fetch once installed, and leaves a chosen one alone", async () => {
      installCrawlerIdentity();

      await get();
      await get({ headers: { Accept: "application/json" } });
      await get({ headers: { "user-agent": "opuspopuli-eval-harness" } });

      expect(seen).toEqual([
        CRAWLER_USER_AGENT,
        CRAWLER_USER_AGENT,
        "opuspopuli-eval-harness",
      ]);
    });

    it("survives a connection pool installed afterwards", async () => {
      installCrawlerIdentity();
      setGlobalHttpPool({ headersTimeoutMs: 5_000 });

      await get();

      expect(seen).toEqual([CRAWLER_USER_AGENT]);
    });

    it("applies to a pool installed before it", async () => {
      setGlobalHttpPool({ headersTimeoutMs: 5_000 });
      installCrawlerIdentity();

      await get();

      expect(seen).toEqual([CRAWLER_USER_AGENT]);
    });

    it("applies to a pool's own fetch, which passes its dispatcher directly", async () => {
      installCrawlerIdentity();
      const pool = new HttpPoolManager();

      await (await pool.fetch(url)).text();
      await pool.destroy();

      expect(seen).toEqual([CRAWLER_USER_AGENT]);
    });

    it("sends one identity when installed twice", async () => {
      installCrawlerIdentity();
      installCrawlerIdentity();

      await get();

      expect(seen).toEqual([CRAWLER_USER_AGENT]);
    });
  });
});
