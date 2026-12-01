import { permanentRedirect } from "next/navigation";
import OldCountyPage from "@/app/region/county/page";

jest.mock("next/navigation", () => ({
  permanentRedirect: jest.fn(() => {
    throw new Error("NEXT_REDIRECT");
  }),
}));

const visit = (searchParams: Record<string, string>) =>
  OldCountyPage({ searchParams: Promise.resolve(searchParams) });

describe("the county page's old address (#1477, Q8)", () => {
  beforeEach(() => jest.clearAllMocks());

  it("moves ?fips= to /region/county/[fips]", async () => {
    await expect(visit({ fips: "06097" })).rejects.toThrow("NEXT_REDIRECT");
    expect(permanentRedirect).toHaveBeenCalledWith("/region/county/06097");
  });

  it("sends a request with no county, or a malformed one, to the region home", async () => {
    await expect(visit({})).rejects.toThrow("NEXT_REDIRECT");
    await expect(visit({ fips: "../x" })).rejects.toThrow("NEXT_REDIRECT");
    expect(permanentRedirect).toHaveBeenNthCalledWith(1, "/region");
    expect(permanentRedirect).toHaveBeenNthCalledWith(2, "/region");
  });
});
