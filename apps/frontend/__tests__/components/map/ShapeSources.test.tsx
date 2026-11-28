import { retrievedOn } from "@/components/map/ShapeSources";

describe("retrievedOn (#1498)", () => {
  it("names the UTC day, so the server and the browser agree", () => {
    // 23:30 Pacific on the 27th is the 28th in UTC; a reader's local zone
    // must not move it, or hydration discards the server's drawing.
    expect(retrievedOn("2026-11-28T07:30:00.000Z")).toBe(
      retrievedOn("2026-11-28T00:00:00.000Z"),
    );
    expect(retrievedOn("2026-11-28T07:30:00.000Z")).toMatch(/28/);
  });

  it("shows an unreadable value as given rather than 'Invalid Date'", () => {
    expect(retrievedOn("not a date")).toBe("not a date");
  });
});
