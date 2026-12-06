/**
 * WCAG 2.2 AA tests for the next election in your county's Act band (#1490):
 * the election with its deadlines and measures, and a calendar that couldn't
 * be read.
 */
import { render } from "@testing-library/react";
import { axe, toHaveNoViolations } from "jest-axe";
import "@/lib/i18n";
import { ActBand } from "@/components/region/county/CountySections";
import type { NextElection } from "@/lib/graphql/counties";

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
