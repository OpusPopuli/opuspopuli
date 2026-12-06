/**
 * WCAG 2.2 AA tests for your county's Act band: the next election with its
 * deadlines and measures, a calendar that couldn't be read (#1490), and the
 * next meeting with how to comment, in the agenda's words (#1495).
 */
import { fireEvent, render } from "@testing-library/react";
import { axe, toHaveNoViolations } from "jest-axe";
import "@/lib/i18n";
import { ActBand } from "@/components/region/county/CountySections";
import type { CountyMeeting, NextElection } from "@/lib/graphql/counties";

expect.extend(toHaveNoViolations);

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
  measures: [{ id: "m-a", title: "Measure A: Library Funding" }],
};

describe("Act band: the next election, accessibility", () => {
  it("has no violations with an election, its deadlines and measures", async () => {
    const { container } = render(
      <main>
        <ActBand
          meeting={null}
          election={ELECTION}
          ownSeat={null}
          board={null}
          legislators={[]}
        />
      </main>,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it("has no violations when the calendar couldn't be read", async () => {
    const { container } = render(
      <main>
        <ActBand
          meeting={null}
          election={null}
          electionFailed
          ownSeat={null}
          board={null}
          legislators={[]}
        />
      </main>,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe("Act band: how to comment at the next meeting, accessibility (#1495)", () => {
  const MEETING: CountyMeeting = {
    id: "m1",
    title: "Board of Supervisors — Jan 5, 2027",
    body: "Board of Supervisors",
    scheduledAt: "2027-01-05T17:00:00.000Z",
    agendaUrl: "https://meetings.example.gov/agenda/1.pdf",
    publicComment: {
      text: "PUBLIC COMMENT: Comment in person, or in writing to clerk@county.example.gov.\nRegistration Link: https://webinar.example.com/register/abc123",
      sourceUrl: "https://meetings.example.gov/agenda/1.pdf",
      retrievedAt: "2026-12-06T10:00:00.000Z",
      language: "en",
    },
  };

  it("has no violations with the agenda's passage, its links and its source, closed and open", async () => {
    const { container } = render(
      <main>
        <ActBand
          meeting={MEETING}
          election={null}
          ownSeat={null}
          board={null}
          legislators={[]}
        />
      </main>,
    );
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(
      container.querySelector("button[aria-expanded='false']") as Element,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});
