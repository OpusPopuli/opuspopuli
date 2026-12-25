import * as cheerio from "cheerio";
import {
  resolveAgainstBaseHref,
  resolveDocumentUrl,
} from "../src/extraction/document-url";

const page = "https://www.example.gov/board/District1.aspx";
const plain = cheerio.load("<html><body></body></html>");
const withBase = cheerio.load(
  '<html><head><base href="https://cdn.example.gov/files/"></head></html>',
);

describe("resolveDocumentUrl (#1632)", () => {
  it.each([
    ["/img/a.jpg", "https://www.example.gov/img/a.jpg"],
    ["a.jpg", "https://www.example.gov/board/a.jpg"],
    ["../a.jpg", "https://www.example.gov/a.jpg"],
    ["//photos.example.org/a.jpg", "https://photos.example.org/a.jpg"],
    [" /img/padded.jpg ", "https://www.example.gov/img/padded.jpg"],
  ])("resolves %s against the page", (value, expected) => {
    expect(resolveDocumentUrl(value, "src", plain, page)).toBe(expected);
  });

  it("prefers the page's <base href>", () => {
    expect(resolveDocumentUrl("a.jpg", "src", withBase, page)).toBe(
      "https://cdn.example.gov/files/a.jpg",
    );
  });

  it.each([
    "https://example.org/a.jpg",
    "mailto:a@example.gov",
    "tel:+18315551212",
    "javascript:void(0)",
    "#top",
    "",
  ])("leaves %p as written", (value) => {
    expect(resolveDocumentUrl(value, "href", plain, page)).toBe(value);
  });

  it("leaves attributes that are not URLs alone", () => {
    expect(resolveDocumentUrl("/x", "alt", plain, page)).toBe("/x");
  });

  it("leaves a relative value when there is no page URL or base", () => {
    expect(resolveDocumentUrl("/x.jpg", "src", plain, undefined)).toBe(
      "/x.jpg",
    );
  });

  it("keeps the value when the page URL is malformed", () => {
    expect(resolveDocumentUrl("/x.jpg", "src", plain, "not a url")).toBe(
      "/x.jpg",
    );
  });
});

describe("resolveAgainstBaseHref (moved, unchanged)", () => {
  it("resolves only under a declared base", () => {
    expect(resolveAgainstBaseHref("a.pdf", "href", withBase)).toBe(
      "https://cdn.example.gov/files/a.pdf",
    );
    expect(resolveAgainstBaseHref("a.pdf", "href", plain)).toBe("a.pdf");
  });
});
