/**
 * A visitor's location on their own device (#1456): ids only, and every
 * storage failure survivable.
 */
import {
  MAX_VISITOR_JURISDICTIONS,
  VISITOR_COUNTY_KEY,
  VISITOR_LOCATION_KEY,
  clearVisitorJurisdictionIds,
  clearVisitorLocation,
  parseVisitorCounty,
  subscribeVisitorCounty,
  visitorCountySnapshot,
  writeVisitorCounty,
  parseVisitorJurisdictionIds,
  readVisitorJurisdictionIds,
  subscribeVisitorLocation,
  visitorLocationSnapshot,
  writeVisitorJurisdictionIds,
} from "@/lib/visitor-location";

const A = "8438a0d7-a136-4071-8761-b704ab76bea7";
const B = "2fef3a2a-7497-4271-9dbd-10ad1d6ad4c4";

/** n distinct, valid UUIDs. */
const uuids = (n: number) =>
  Array.from(
    { length: n },
    (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  );

describe("visitor location storage", () => {
  beforeEach(() => {
    localStorage.clear();
    jest.restoreAllMocks();
  });

  it("round-trips ids", () => {
    expect(writeVisitorJurisdictionIds([A, B])).toBe(true);
    expect(readVisitorJurisdictionIds()).toEqual([A, B]);
  });

  it("stores ids and nothing else", () => {
    writeVisitorJurisdictionIds([A]);
    expect(localStorage.getItem(VISITOR_LOCATION_KEY)).toBe(
      JSON.stringify([A]),
    );
  });

  it("drops anything that isn't a UUID, deduplicates and caps", () => {
    expect(
      parseVisitorJurisdictionIds(
        JSON.stringify([A, A, "1315 10th St", 42, null, B]),
      ),
    ).toEqual([A, B]);
    const many = uuids(MAX_VISITOR_JURISDICTIONS + 5);
    writeVisitorJurisdictionIds(many);
    expect(readVisitorJurisdictionIds()).toHaveLength(
      MAX_VISITOR_JURISDICTIONS,
    );
  });

  it("reads malformed or foreign values as no location", () => {
    localStorage.setItem(VISITOR_LOCATION_KEY, "{not json");
    expect(readVisitorJurisdictionIds()).toEqual([]);
    localStorage.setItem(VISITOR_LOCATION_KEY, JSON.stringify({ ids: [A] }));
    expect(readVisitorJurisdictionIds()).toEqual([]);
  });

  it("survives storage that refuses to be read", () => {
    jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    expect(visitorLocationSnapshot()).toBe("");
    expect(readVisitorJurisdictionIds()).toEqual([]);
  });

  it("reports a refused write instead of throwing", () => {
    jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    expect(writeVisitorJurisdictionIds([A])).toBe(false);
  });

  it("clears, even when storage refuses", () => {
    writeVisitorJurisdictionIds([A]);
    clearVisitorJurisdictionIds();
    expect(readVisitorJurisdictionIds()).toEqual([]);
    jest.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    expect(() => clearVisitorJurisdictionIds()).not.toThrow();
  });

  it("tells subscribers about writes and clears in this tab", () => {
    const onChange = jest.fn();
    const unsubscribe = subscribeVisitorLocation(onChange);
    writeVisitorJurisdictionIds([A]);
    clearVisitorJurisdictionIds();
    expect(onChange).toHaveBeenCalledTimes(2);
    unsubscribe();
    writeVisitorJurisdictionIds([B]);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("tells subscribers about changes from other tabs, for this key only", () => {
    const onChange = jest.fn();
    const unsubscribe = subscribeVisitorLocation(onChange);
    globalThis.dispatchEvent(
      new StorageEvent("storage", { key: VISITOR_LOCATION_KEY }),
    );
    globalThis.dispatchEvent(new StorageEvent("storage", { key: "theme" }));
    expect(onChange).toHaveBeenCalledTimes(1);
    unsubscribe();
  });
});

describe("the visitor's county (#1479)", () => {
  beforeEach(() => localStorage.clear());

  it("keeps a county's code and nothing else", () => {
    expect(writeVisitorCounty("06097")).toBe(true);
    expect(localStorage.getItem(VISITOR_COUNTY_KEY)).toBe("06097");
    expect(parseVisitorCounty(visitorCountySnapshot())).toBe("06097");
  });

  it("refuses anything that isn't a five-digit county code", () => {
    for (const bad of ["6097", "060977", "sonoma", "06097 ", ""]) {
      expect(writeVisitorCounty(bad)).toBe(false);
      expect(parseVisitorCounty(bad)).toBeNull();
    }
    expect(localStorage.getItem(VISITOR_COUNTY_KEY)).toBeNull();
  });

  it("reports a refused write, so the caller knows it won't last", () => {
    jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    expect(writeVisitorCounty("06097")).toBe(false);
    jest.restoreAllMocks();
  });

  it("reads as no county when storage can't be read", () => {
    jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    expect(visitorCountySnapshot()).toBe("");
    jest.restoreAllMocks();
  });

  it("clears the county with the districts, and says so once", () => {
    writeVisitorCounty("06097");
    writeVisitorJurisdictionIds([A]);
    const onChange = jest.fn();
    const unsubscribe = subscribeVisitorCounty(onChange);
    clearVisitorLocation();
    expect(localStorage.getItem(VISITOR_COUNTY_KEY)).toBeNull();
    expect(localStorage.getItem(VISITOR_LOCATION_KEY)).toBeNull();
    expect(onChange).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("hears another tab change the county, for its key only", () => {
    const onChange = jest.fn();
    const unsubscribe = subscribeVisitorCounty(onChange);
    globalThis.dispatchEvent(
      new StorageEvent("storage", { key: VISITOR_COUNTY_KEY }),
    );
    globalThis.dispatchEvent(new StorageEvent("storage", { key: "theme" }));
    expect(onChange).toHaveBeenCalledTimes(1);
    unsubscribe();
  });
});
