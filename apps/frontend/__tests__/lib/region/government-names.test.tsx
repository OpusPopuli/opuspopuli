/**
 * The region's names for its government, in the reader's language (#1557),
 * and generic words where it names none.
 */
import { renderHook } from "@testing-library/react";
import i18n from "@/lib/i18n";
import { inLanguage, useGovernmentNames } from "@/lib/region/government-names";

let mockGovernment: unknown = null;
jest.mock("@/components/civics/CivicsContext", () => ({
  useCivics: () => ({ government: mockGovernment }),
}));

const DELEGATES = {
  chambers: [
    {
      districtType: "STATE_ASSEMBLY_DISTRICT",
      chamber: { en: "House of Delegates", es: "Cámara de Delegados" },
      member: { en: "delegate", es: "delegado" },
    },
  ],
  countyBoard: {
    name: { en: "Board of Commissioners", es: null },
    member: { en: "commissioner", es: "comisionado" },
  },
};

afterEach(async () => {
  mockGovernment = null;
  await i18n.changeLanguage("en");
});

describe("inLanguage", () => {
  it("reads the reader's language, else the English", () => {
    expect(inLanguage({ en: "Senate", es: "Senado" }, "es")).toBe("Senado");
    expect(inLanguage({ en: "Senate", es: "Senado" }, "es-MX")).toBe("Senado");
    expect(inLanguage({ en: "Senate", es: null }, "es")).toBe("Senate");
  });
});

describe("useGovernmentNames (#1557)", () => {
  it("names the region's chambers and board, as it declares them", () => {
    mockGovernment = DELEGATES;
    const { result } = renderHook(() => useGovernmentNames());

    expect(result.current.member("STATE_ASSEMBLY_DISTRICT")).toBe("delegate");
    expect(result.current.chamber("STATE_ASSEMBLY_DISTRICT")).toBe(
      "House of Delegates",
    );
    expect(result.current.boardMember).toBe("commissioner");
    expect(result.current.namedChambers).toEqual(["House of Delegates"]);
  });

  it("falls back to generic words for a chamber it doesn't name", () => {
    mockGovernment = DELEGATES;
    const { result } = renderHook(() => useGovernmentNames());

    expect(result.current.member("STATE_SENATE_DISTRICT")).toBe(
      "member of the state's upper house",
    );
  });

  it("says it in Spanish, and the English where the region gives no Spanish", async () => {
    mockGovernment = DELEGATES;
    await i18n.changeLanguage("es");
    const { result } = renderHook(() => useGovernmentNames());

    expect(result.current.member("STATE_ASSEMBLY_DISTRICT")).toBe("delegado");
    expect(result.current.boardName).toBe("Board of Commissioners");
  });

  it("names nothing of another state's where the region names none", () => {
    const { result } = renderHook(() => useGovernmentNames());

    expect(result.current.boardMember).toBe("board member");
    expect(result.current.boardName).toBe("County board");
    expect(result.current.namedChambers).toEqual([]);
  });
});
