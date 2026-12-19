import {
  deleteNestedValue,
  getNestedValue,
  setNestedValue,
} from "../src/extraction/nested-path";

describe("nested-path (#1605)", () => {
  describe("setNestedValue", () => {
    it("sets a plain key when the path has no dot", () => {
      const data: Record<string, unknown> = {};
      setNestedValue(data, "name", "Ada");
      expect(data).toEqual({ name: "Ada" });
    });

    it("creates intermediate objects and keeps siblings", () => {
      const data: Record<string, unknown> = { contactInfo: { email: "a@b.c" } };
      setNestedValue(data, "contactInfo.website", "https://x.gov");
      expect(data).toEqual({
        contactInfo: { email: "a@b.c", website: "https://x.gov" },
      });
    });

    it("replaces an intermediate that is not a plain object", () => {
      const data: Record<string, unknown> = { contactInfo: ["x"] };
      setNestedValue(data, "contactInfo.email", "a@b.c");
      expect(data).toEqual({ contactInfo: { email: "a@b.c" } });
    });

    it.each(["__proto__.polluted", "a.constructor.prototype", "a..b", ""])(
      "ignores an unsafe or empty path (%s)",
      (path) => {
        const data: Record<string, unknown> = {};
        setNestedValue(data, path, "x");
        expect(data).toEqual({});
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      },
    );
  });

  describe("getNestedValue", () => {
    it("reads a nested value, and undefined past a missing segment", () => {
      const data = { contactInfo: { email: "a@b.c" } };
      expect(getNestedValue(data, "contactInfo.email")).toBe("a@b.c");
      expect(getNestedValue(data, "contactInfo.phone")).toBeUndefined();
      expect(getNestedValue(data, "office.phone")).toBeUndefined();
    });

    it("does not read inherited properties", () => {
      expect(getNestedValue({}, "toString")).toBeUndefined();
    });
  });

  describe("deleteNestedValue", () => {
    it("removes a nested value and leaves its siblings", () => {
      const data = { contactInfo: { email: "a@b.c", website: "x" } };
      deleteNestedValue(data, "contactInfo.website");
      expect(data).toEqual({ contactInfo: { email: "a@b.c" } });
    });

    it("removes a plain key", () => {
      const data: Record<string, unknown> = { title: "t", body: "b" };
      deleteNestedValue(data, "title");
      expect(data).toEqual({ body: "b" });
    });

    it("does nothing when the parent is missing", () => {
      const data: Record<string, unknown> = { title: "t" };
      deleteNestedValue(data, "contactInfo.email");
      expect(data).toEqual({ title: "t" });
    });
  });
});
