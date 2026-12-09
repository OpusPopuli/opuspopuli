/**
 * The county page's dates in the reader's language (#1541): a Spanish
 * reader is told to register "antes del 21 de febrero de 2028", not "antes
 * del Feb 21, 2028". Run west of UTC (`jest.globalSetup.js`), so a date that
 * slipped a day (#1167) would show here too.
 */
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import i18n from "@/lib/i18n";
import { ActBand } from "@/components/region/county/CountySections";
import { VoiceSection } from "@/components/region/county/VoiceSection";
import type { CountyMeeting, NextElection } from "@/lib/graphql/counties";

const ELECTION: NextElection = {
  fips: "06097",
  date: "2028-03-07",
  kind: "primary",
  name: "Presidential Primary Election",
  countySpecial: false,
  registrationDeadline: "2028-02-21",
  vbmRequestDeadline: "2028-02-29",
  sourceUrl: "https://elections.example.gov/key-dates",
  retrievedAt: "2026-12-06T00:00:00.000Z",
  measuresLoaded: true,
  measures: [],
};

const MEETING: CountyMeeting = {
  id: "m1",
  title: "Board of Supervisors",
  body: "Board of Supervisors",
  // 09:00 in California, on the 5th.
  scheduledAt: "2027-01-05T17:00:00.000Z",
  agendaUrl: null,
  publicComment: null,
};

/** The Act band, and the next meeting beside the voice figures (#1553). */
const renderBand = () =>
  render(
    <>
      <ActBand
        election={ELECTION}
        ownSeat={null}
        board={null}
        legislators={[]}
      />
      <VoiceSection
        voice={null}
        countyFips="06097"
        meeting={MEETING}
        showComment
      />
    </>,
  );

describe("Act band dates in the reader's language (#1541)", () => {
  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("reads every date in Spanish for a Spanish reader, on its own day", async () => {
    await i18n.changeLanguage("es");
    renderBand();
    expect(screen.getByText("7 de marzo de 2028")).toBeInTheDocument();
    expect(
      screen.getByText("Inscríbete para votar antes del 21 de febrero de 2028"),
    ).toBeInTheDocument();
    expect(screen.getByText(/29 de febrero de 2028/)).toBeInTheDocument();
    expect(screen.getByText(/6 de diciembre de 2026/)).toBeInTheDocument();
    expect(screen.getByText(/5 de enero de 2027/)).toBeInTheDocument();
    expect(screen.queryByText(/Feb|Mar|Dec|Jan/)).not.toBeInTheDocument();
  });

  it("reads them in English for an English reader", async () => {
    renderBand();
    expect(screen.getByText("Mar 7, 2028")).toBeInTheDocument();
    expect(screen.getByText(/Feb 21, 2028/)).toBeInTheDocument();
  });
});
