import en from "@/locales/en/briefing.json";
import es from "@/locales/es/briefing.json";

/**
 * Each briefing card passes `t("whyThis.madeFrom.<kind>")` to its receipt
 * (#1586). A missing key would print the raw key as what the explanation was
 * made from, so every kind must exist, non-empty, in both languages.
 */
describe("whyThis.madeFrom strings", () => {
  const KINDS = ["bill", "proposition", "representative", "committee"];

  it.each([
    ["en", en],
    ["es", es],
  ])("%s has a non-empty line for every explanation kind", (_lang, bundle) => {
    const madeFrom = (
      bundle as { whyThis: { madeFrom: Record<string, string> } }
    ).whyThis.madeFrom;
    for (const kind of KINDS) {
      expect(madeFrom[kind]?.trim()).toBeTruthy();
    }
  });
});

/**
 * The greeting's receipt (#1452) passes `t("greeting.madeFrom")` the same way.
 */
describe("greeting.madeFrom string", () => {
  it.each([
    ["en", en],
    ["es", es],
  ])("%s says what the opening paragraph was made from", (_lang, bundle) => {
    const { madeFrom } = (
      bundle as { greeting: { madeFrom: Record<string, string> } }
    ).greeting;
    // One line for a greeting written with the reader's first name, one
    // without: the receipt never claims a name it was not given.
    expect(madeFrom.named?.trim()).toBeTruthy();
    expect(madeFrom.noName?.trim()).toBeTruthy();
  });
});
