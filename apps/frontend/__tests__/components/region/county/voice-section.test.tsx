/**
 * How far your voice carries (#1553, R8): the people each official the
 * reader elects answers to, with its working and sources, and the next
 * chance to be heard.
 */
import { render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { axe, toHaveNoViolations } from "jest-axe";
import i18n from "@/lib/i18n";
import { VoiceSection } from "@/components/region/county/VoiceSection";
import { voiceOf } from "@/lib/region/county-voice";
import type {
  CountyMeeting,
  CountyStatistic,
  CountyThreshold,
  LegislativeChamber,
} from "@/lib/graphql/counties";

expect.extend(toHaveNoViolations);

/**
 * The region's names for its government (#1557), as its config declares
 * them; null where it declares none.
 */
let mockGovernment: unknown = {
  chambers: [
    {
      districtType: "STATE_ASSEMBLY_DISTRICT",
      chamber: { en: "Assembly", es: "Asamblea" },
      member: {
        en: "state Assembly member",
        es: "miembro de la Asamblea estatal",
      },
    },
    {
      districtType: "STATE_SENATE_DISTRICT",
      chamber: { en: "Senate", es: "Senado" },
      member: { en: "state senator", es: "senador estatal" },
    },
  ],
  countyBoard: {
    name: { en: "Board of Supervisors", es: "Junta de Supervisores" },
    member: { en: "supervisor", es: "supervisor" },
  },
};
jest.mock("@/components/civics/CivicsContext", () => ({
  useCivics: () => ({ government: mockGovernment }),
}));

const POPULATION: CountyStatistic = {
  metric: "population",
  value: 484_022,
  marginOfError: null,
  unit: "people",
  vintage: "January 1, 2026",
  asOf: "2026-01-01",
  stateValue: 39_592_978,
  sourceName: "Example Finance Department",
  sourceUrl: "https://finance.example.gov/e1.xlsx",
  retrievedAt: "2026-12-07T00:00:00.000Z",
};

const COUNTY = { fips: "06097", population: null } as CountyThreshold;

const CHAMBERS: LegislativeChamber[] = [
  {
    type: "STATE_ASSEMBLY_DISTRICT",
    districts: 80,
    sourceName: "Example Lower Districts",
    sourceUrl: "https://boundaries.example.gov/lower",
    retrievedAt: "2026-12-03T00:00:00.000Z",
  },
  {
    type: "STATE_SENATE_DISTRICT",
    districts: 40,
    sourceName: "Example Upper Districts",
    sourceUrl: "https://boundaries.example.gov/upper",
    retrievedAt: "2026-12-03T00:00:00.000Z",
  },
];

const VOICE = voiceOf(COUNTY, [POPULATION], 5, CHAMBERS);

const MEETING: CountyMeeting = {
  id: "m1",
  title: "Board of Supervisors",
  body: "Board of Supervisors",
  scheduledAt: "2026-12-15T16:30:00.000Z",
  agendaUrl: "https://county.example/agenda",
  publicComment: {
    text: "Comment in person, or in writing to the clerk.",
    language: "en",
    sourceUrl: "https://county.example/agenda",
    retrievedAt: "2026-12-07T00:00:00.000Z",
  },
} as CountyMeeting;

const shares = () =>
  within(screen.getByTestId("voice-shares"))
    .getAllByRole("term")
    .map((dt) => `${dt.textContent}: ${dt.nextElementSibling?.textContent}`);

const renderVoice = () =>
  render(
    <VoiceSection
      voice={VOICE}
      countyFips="06097"
      meeting={null}
      showComment
    />,
  );

describe("VoiceSection (#1553)", () => {
  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("gives the people each official answers to, from the board up", () => {
    render(
      <VoiceSection
        voice={VOICE}
        countyFips="06097"
        meeting={null}
        showComment
      />,
    );
    expect(shares()).toEqual([
      "Each supervisor: 96,804",
      "Each state Assembly member: about 495,000",
      "Each state senator: about 990,000",
    ]);
    expect(
      screen.getByText(
        "Each state senator answers to about 10 times as many people as each supervisor here.",
      ),
    ).toBeInTheDocument();
  });

  it("draws a dot for every 10,000 residents, hidden from a screen reader", () => {
    const { container } = render(
      <VoiceSection
        voice={VOICE}
        countyFips="06097"
        meeting={null}
        showComment
      />,
    );
    const dots = [...container.querySelectorAll("[data-dots]")];
    expect(dots.map((d) => d.getAttribute("data-dots"))).toEqual([
      "10",
      "50",
      "99",
    ]);
    expect(dots.every((d) => d.getAttribute("aria-hidden") === "true")).toBe(
      true,
    );
  });

  it("shows its working, and cites the population and each district map", () => {
    render(
      <VoiceSection
        voice={VOICE}
        countyFips="06097"
        meeting={null}
        showComment
      />,
    );
    expect(
      screen.getByText(
        "Each supervisor: the county's population, 484,022, divided by its 5 seats.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Each state senator: California's population, 39,592,978, divided by its 40 Senate districts, to the nearest thousand.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /Example Finance Department/ }),
    ).toHaveAttribute("href", "https://finance.example.gov/e1.xlsx");
    expect(
      screen.getByRole("link", { name: /Example Upper Districts/ }),
    ).toHaveAttribute("href", "https://boundaries.example.gov/upper");
  });

  it("gives the next chance to be heard, with how to comment in the reader's own county", () => {
    render(
      <VoiceSection
        voice={VOICE}
        countyFips="06097"
        meeting={MEETING}
        showComment
      />,
    );
    const next = screen
      .getByText("Your next chance to be heard")
      .closest("div") as HTMLElement;
    expect(within(next).getByRole("link", { name: "Agenda" })).toHaveAttribute(
      "href",
      "https://county.example/agenda",
    );
    expect(within(next).getByTestId("public-comment")).toBeInTheDocument();
    expect(next).toHaveAttribute("id", "county-next-meeting");
  });

  it("draws no dot for a seat of fewer than 5,000 residents, which one would overstate", () => {
    const small = voiceOf(
      COUNTY,
      [{ ...POPULATION, value: 1_200, stateValue: null }],
      5,
      [],
    );
    const { container } = render(
      <VoiceSection
        voice={small}
        countyFips="06097"
        meeting={null}
        showComment
      />,
    );
    expect(container.querySelector("[data-dots]")).toHaveAttribute(
      "data-dots",
      "0",
    );
    expect(shares()).toEqual(["Each supervisor: 240"]);
  });

  it("shows its working without the state's name where it has none to give", () => {
    render(
      <VoiceSection
        voice={VOICE}
        countyFips="99001"
        meeting={null}
        showComment
      />,
    );
    expect(
      screen.getByText(
        "Each state Assembly member: the state's population, 39,592,978, divided by its 80 Assembly districts, to the nearest thousand.",
      ),
    ).toBeInTheDocument();
  });

  it("keeps how to comment with the reader's own county (Q10)", () => {
    render(
      <VoiceSection
        voice={VOICE}
        countyFips="06097"
        meeting={MEETING}
        showComment={false}
      />,
    );
    expect(screen.queryByTestId("public-comment")).not.toBeInTheDocument();
    // Another county's meeting isn't "yours".
    expect(screen.getByText("Next board meeting")).toBeInTheDocument();
    expect(
      screen.queryByText("Your next chance to be heard"),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Agenda" })).toBeInTheDocument();
  });

  it("says the next meeting couldn't be read, rather than showing none", () => {
    render(
      <VoiceSection
        voice={null}
        countyFips="06097"
        meeting={null}
        meetingFailed
        showComment
      />,
    );
    expect(
      screen.getByText("The next meeting couldn't be loaded just now."),
    ).toBeInTheDocument();
  });

  it("gives the board's share alone without the state's districts", () => {
    render(
      <VoiceSection
        voice={voiceOf(COUNTY, [POPULATION], 5, [])}
        countyFips="06097"
        meeting={null}
        showComment
      />,
    );
    expect(shares()).toEqual(["Each supervisor: 96,804"]);
    expect(screen.queryByText(/times as many/)).not.toBeInTheDocument();
  });

  it("reads in Spanish for a Spanish reader", async () => {
    await i18n.changeLanguage("es");
    render(
      <VoiceSection
        voice={VOICE}
        countyFips="06097"
        meeting={MEETING}
        showComment
      />,
    );
    expect(
      screen.getByRole("heading", { name: "Hasta dónde llega tu voz" }),
    ).toBeInTheDocument();
    expect(shares()[2]).toBe("Cada senador estatal: unos 990,000");
  });

  describe("a region that names none of its government (#1557)", () => {
    let named: unknown;
    beforeEach(() => {
      named = mockGovernment;
      mockGovernment = null;
    });
    afterEach(async () => {
      mockGovernment = named;
      await i18n.changeLanguage("en");
    });

    it("says what each official is in general terms, not another state's", () => {
      renderVoice();
      const shares = screen.getByTestId("voice-shares");

      expect(within(shares).getByText("Each board member")).toBeInTheDocument();
      expect(
        within(shares).getByText("Each member of the state's lower house"),
      ).toBeInTheDocument();
      expect(screen.queryByText(/Assembly|senator|supervisor/)).toBeNull();
    });

    it("says it in Spanish too", async () => {
      await i18n.changeLanguage("es");
      renderVoice();

      expect(screen.getByText("Cada miembro de la junta")).toBeInTheDocument();
      expect(
        screen.getByText("Cada miembro de la cámara alta estatal"),
      ).toBeInTheDocument();
    });
  });

  it("has no accessibility violations", async () => {
    const { container } = render(
      <VoiceSection
        voice={VOICE}
        countyFips="06097"
        meeting={MEETING}
        showComment
      />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});
