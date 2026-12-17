import {
  collectSourceFailures,
  describeSourceFailure,
  reportSourceFailure,
  withoutQueryStrings,
} from "../src/declarative/source-failures";

const failure = (url: string) => ({
  dataType: "meetings",
  url,
  message: "HTTP 403: Forbidden",
});

describe("source failures (#1595)", () => {
  it("collects what is reported inside the run", async () => {
    const { value, failures } = await collectSourceFailures(async () => {
      await Promise.resolve();
      reportSourceFailure(failure("https://a.example.gov"));
      return 7;
    });

    expect(value).toBe(7);
    expect(failures).toEqual([failure("https://a.example.gov")]);
  });

  it("drops a report made outside any run", () => {
    expect(() =>
      reportSourceFailure(failure("https://a.example.gov")),
    ).not.toThrow();
  });

  it("keeps concurrent runs apart", async () => {
    const run = (url: string, delayMs: number) =>
      collectSourceFailures(async () => {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        reportSourceFailure(failure(url));
      });

    const [a, b] = await Promise.all([
      run("https://a.example.gov", 10),
      run("https://b.example.gov", 0),
    ]);

    expect(a.failures.map((f) => f.url)).toEqual(["https://a.example.gov"]);
    expect(b.failures.map((f) => f.url)).toEqual(["https://b.example.gov"]);
  });

  it("describes a failure without the URL's query string", () => {
    expect(
      describeSourceFailure(
        failure("https://api.example.gov/v1/events?token=secret&$top=10"),
      ),
    ).toBe(
      "meetings source https://api.example.gov/v1/events failed: HTTP 403: Forbidden",
    );
  });

  it("takes query strings out of the message too", () => {
    expect(
      describeSourceFailure({
        ...failure("https://api.example.gov/v1/events"),
        message:
          "Failed to fetch https://api.example.gov/v1/events?token=secret: HTTP 403",
      }),
    ).toBe(
      "meetings source https://api.example.gov/v1/events failed: Failed to fetch https://api.example.gov/v1/events HTTP 403",
    );
  });

  it("leaves text without a URL alone", () => {
    expect(withoutQueryStrings("API error HTTP 403: Forbidden")).toBe(
      "API error HTTP 403: Forbidden",
    );
  });
});
