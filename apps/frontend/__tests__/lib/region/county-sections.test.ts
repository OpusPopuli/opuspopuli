import {
  actHasContent,
  boardInAct,
  countySections,
  residentsPerSeat,
  type CountyFacts,
} from "@/lib/region/county-sections";

const NOTHING: CountyFacts = {
  isHome: false,
  hasLeverage: true,
  hasShape: false,
  boardLoaded: false,
  hasNextMeeting: false,
  hasNextElection: false,
  hasOwnSeat: false,
  hasLegislators: false,
  hasFigures: false,
};

describe("county sections (#1477, plan §2.7, §3)", () => {
  it("gives a county with only its threshold the ballot decision and nothing else (#1553)", () => {
    const bare = { ...NOTHING, hasLeverage: false };
    expect(countySections(bare)).toEqual(["decisions"]);
    expect(countySections({ ...bare, isHome: true })).toEqual(["decisions"]);
  });

  it("shows where your effort counts only when residents per seat can be worked out", () => {
    expect(countySections(NOTHING)).toEqual(["leverage", "decisions"]);
    expect(countySections({ ...NOTHING, hasLeverage: false })).not.toContain(
      "leverage",
    );
  });

  it("leads another county with its next meeting line, shape, board, then leverage", () => {
    expect(
      countySections({
        ...NOTHING,
        hasShape: true,
        boardLoaded: true,
        hasNextMeeting: true,
      }),
    ).toEqual(["actLine", "shape", "board", "leverage", "decisions"]);
  });

  it("leads your county with what you can do (R3)", () => {
    expect(
      countySections({
        ...NOTHING,
        isHome: true,
        hasShape: true,
        boardLoaded: true,
        hasOwnSeat: true,
        hasLegislators: true,
      }),
    ).toEqual(["act", "leverage", "shape", "board", "decisions"]);
  });

  it("puts the board in your Act band when no single seat is yours, and not twice", () => {
    const facts = { ...NOTHING, isHome: true, boardLoaded: true };
    expect(boardInAct(facts)).toBe(true);
    expect(countySections(facts)).toEqual(["act", "leverage", "decisions"]);
  });

  it("gives another county no Act band, only the compact line", () => {
    const facts = { ...NOTHING, boardLoaded: true, hasNextMeeting: true };
    expect(countySections(facts)).not.toContain("act");
    expect(boardInAct(facts)).toBe(false);
  });

  it("has an Act band only with something to act on", () => {
    expect(actHasContent({ ...NOTHING, isHome: true })).toBe(false);
    expect(
      actHasContent({ ...NOTHING, isHome: true, hasLegislators: true }),
    ).toBe(true);
  });

  describe("residentsPerSeat", () => {
    it("divides a sourced population by the seats", () => {
      expect(residentsPerSeat(485_375, true, 5)).toBe(97_075);
    });

    it.each([
      [null, true, 5],
      [485_375, false, 5],
      [485_375, true, 0],
    ])(
      "is null without a sourced population and a roster (%p, %p, %p)",
      (pop, sourced, seats) => {
        expect(residentsPerSeat(pop, sourced, seats)).toBeNull();
      },
    );
  });
});

describe("Know your county's place (#1490)", () => {
  it("comes last, below everything else, in your county and another", () => {
    const full = {
      ...NOTHING,
      hasShape: true,
      boardLoaded: true,
      hasNextMeeting: true,
      hasFigures: true,
    };
    expect(countySections(full).slice(-2)).toEqual(["decisions", "figures"]);
    expect(countySections({ ...full, isHome: true }).at(-1)).toBe("figures");
  });

  it("isn't listed for a county without figures", () => {
    expect(countySections(NOTHING)).not.toContain("figures");
  });
});

describe("the next election in your Act band (#1490)", () => {
  it("gives your county an Act band for its next election alone", () => {
    expect(
      countySections({ ...NOTHING, isHome: true, hasNextElection: true })[0],
    ).toBe("act");
  });

  it("gives another county no Act line for an election (Q10)", () => {
    expect(countySections({ ...NOTHING, hasNextElection: true })).toEqual([
      "leverage",
      "decisions",
    ]);
  });
});
