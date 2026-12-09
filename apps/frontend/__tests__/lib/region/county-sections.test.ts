import {
  actHasContent,
  boardInAct,
  countySections,
  type CountyFacts,
} from "@/lib/region/county-sections";

const NOTHING: CountyFacts = {
  isHome: false,
  hasVoice: true,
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
    const bare = { ...NOTHING, hasVoice: false };
    expect(countySections(bare)).toEqual(["decisions"]);
    expect(countySections({ ...bare, isHome: true })).toEqual(["decisions"]);
  });

  it("shows how far your voice carries with residents per seat, or the next meeting (#1553)", () => {
    expect(countySections(NOTHING)).toEqual(["voice", "decisions"]);
    const none = { ...NOTHING, hasVoice: false };
    expect(countySections(none)).not.toContain("voice");
    expect(countySections({ ...none, hasNextMeeting: true })).toEqual([
      "voice",
      "decisions",
    ]);
  });

  it("reads another county's outline, then its voice and next meeting, then its board (R8)", () => {
    expect(
      countySections({
        ...NOTHING,
        hasShape: true,
        boardLoaded: true,
        hasNextMeeting: true,
      }),
    ).toEqual(["shape", "voice", "board", "decisions"]);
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
    ).toEqual(["act", "shape", "voice", "board", "decisions"]);
  });

  it("puts the board in your Act band when no single seat is yours, and not twice", () => {
    const facts = { ...NOTHING, isHome: true, boardLoaded: true };
    expect(boardInAct(facts)).toBe(true);
    expect(countySections(facts)).toEqual(["act", "voice", "decisions"]);
  });

  it("gives another county no Act band", () => {
    const facts = { ...NOTHING, boardLoaded: true, hasNextMeeting: true };
    expect(countySections(facts)).not.toContain("act");
    expect(boardInAct(facts)).toBe(false);
  });

  it("has an Act band only with something to act on, the next meeting being the voice section's (#1553)", () => {
    expect(actHasContent({ ...NOTHING, isHome: true })).toBe(false);
    expect(
      actHasContent({ ...NOTHING, isHome: true, hasNextMeeting: true }),
    ).toBe(false);
    expect(
      actHasContent({ ...NOTHING, isHome: true, hasLegislators: true }),
    ).toBe(true);
  });
});

describe("every figure's place (#1553)", () => {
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
      "voice",
      "decisions",
    ]);
  });
});
