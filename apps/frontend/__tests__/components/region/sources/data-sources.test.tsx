/**
 * Where a county's data comes from, and what we can't read (#1600). Every
 * word is the locale's or the region's public config: the status, reasons
 * and gaps are fixed vocabularies, so no upstream error text can appear.
 */
import { render, screen, within } from "@testing-library/react";
import i18n from "@/lib/i18n";
import {
  CountySourcesSection,
  DataSourceItem,
  SourceLine,
} from "@/components/region/sources/DataSources";
import type { DataSource } from "@/lib/graphql/data-sources";

const read: DataSource = {
  dataType: "meetings",
  status: "READ",
  publisherName: "Napa County Board of Supervisors (Legistar)",
  publisherUrl: "https://napa.legistar.com/Calendar.aspx",
  method: "API",
  lastCheckedAt: "2026-12-20T10:00:00.000Z",
  lastReadAt: "2026-12-19T10:00:00.000Z",
  reason: null,
  checkedOn: null,
  gaps: [],
};
const blocked: DataSource = {
  dataType: "campaign_finance",
  status: "UNAVAILABLE",
  publisherName: "Napa County Elections Division",
  publisherUrl: "https://www.napacounty.gov/405/Campaign-Statements",
  method: "WEB_PAGE",
  lastCheckedAt: null,
  lastReadAt: null,
  reason: "browser-check",
  checkedOn: "2026-12-16",
  gaps: [],
};

function item(source: DataSource) {
  render(
    <ul>
      <DataSourceItem source={source} />
    </ul>,
  );
  return screen.getByTestId("data-source");
}

afterEach(async () => {
  await i18n.changeLanguage("en");
});

describe("DataSourceItem (#1600)", () => {
  it("names a source we read, links its publisher, and says when we checked and read it", () => {
    const row = item(read);

    expect(row).toHaveTextContent("Meetings — Read successfully");
    expect(
      within(row).getByRole("link", {
        name: "Napa County Board of Supervisors (Legistar)",
      }),
    ).toHaveAttribute("href", "https://napa.legistar.com/Calendar.aspx");
    expect(row).toHaveTextContent("official data service");
    expect(row).toHaveTextContent(
      "Last checked Dec 20, 2026 · read successfully Dec 19, 2026",
    );
  });

  it("says what is unavailable, where we tried and what is in the way", () => {
    const row = item(blocked);

    expect(row).toHaveTextContent("Campaign finance — Not yet available");
    expect(row).toHaveTextContent("We tried: Napa County Elections Division");
    expect(
      within(row).getByRole("link", { name: "Napa County Elections Division" }),
    ).toHaveAttribute(
      "href",
      "https://www.napacounty.gov/405/Campaign-Statements",
    );
    expect(row).toHaveTextContent(
      "What's in the way: the site uses a browser check that automated tools can't pass.",
    );
    expect(row).toHaveTextContent("Last confirmed Dec 16, 2026.");
  });

  it("says when a source has been checked but not read successfully", () => {
    const row = item({
      ...read,
      status: "NOT_READ_RECENTLY",
      lastReadAt: null,
    });

    expect(row).toHaveTextContent("Meetings — Not read recently");
    expect(row).toHaveTextContent("not yet read successfully");
  });

  it("says a kind of data has no source yet", () => {
    const row = item({
      ...blocked,
      dataType: "propositions",
      status: "NOT_CONFIGURED",
      publisherName: null,
      publisherUrl: null,
      reason: null,
      checkedOn: null,
    });

    expect(row).toHaveTextContent("Ballot measures — No source yet");
    expect(row).toHaveTextContent("We haven't set up a source for this yet.");
  });

  it("states a gap with its reason", () => {
    const row = item({
      ...read,
      gaps: [
        {
          field: "upcomingMeetings",
          reason: "login-required",
          checkedOn: "2026-12-19",
        },
      ],
    });

    expect(row).toHaveTextContent(
      "Missing upcoming meetings: the source requires an account to read.",
    );
  });

  it("states gaps that share a reason in one line", () => {
    const gap = (field: string) => ({
      field,
      reason: "browser-check",
      checkedOn: "2026-12-19",
    });
    const row = item({
      ...read,
      gaps: [gap("photos"), gap("phone"), gap("website")],
    });

    expect(row).toHaveTextContent(
      "Missing photos, phone numbers, and websites: the site uses a browser check",
    );
    expect(within(row).getAllByText(/^Missing/)).toHaveLength(1);
  });

  it("names a missing biography and email address (#1617)", () => {
    const gap = (field: string) => ({
      field,
      reason: "not-found",
      checkedOn: "2026-12-21",
    });
    const row = item({
      ...read,
      dataType: "representatives",
      gaps: [gap("bio"), gap("email")],
    });

    expect(row).toHaveTextContent("Missing biographies and email addresses:");
    expect(row).not.toHaveTextContent("some details");
  });

  it("names a missing biography in Spanish", async () => {
    await i18n.changeLanguage("es");
    const row = item({
      ...read,
      dataType: "representatives",
      gaps: [{ field: "bio", reason: "not-found", checkedOn: "2026-12-21" }],
    });

    expect(row).toHaveTextContent("las biografías");
  });

  it("names missing election dates (#1617)", () => {
    const row = item({
      ...read,
      dataType: "propositions",
      gaps: [
        { field: "electionDate", reason: "no-dates", checkedOn: "2026-12-21" },
      ],
    });

    expect(row).toHaveTextContent("Missing election dates:");
  });

  it("shows only its own words for anything outside the vocabulary", () => {
    const row = item({
      ...blocked,
      dataType: "something_new",
      reason: "Cloudflare said no",
      gaps: [{ field: "mystery", reason: "HTTP 403", checkedOn: "2026-12-16" }],
    });

    expect(row).toHaveTextContent("Other data — Not yet available");
    expect(row).toHaveTextContent(
      "What's in the way: we haven't found a public source yet.",
    );
    expect(row).toHaveTextContent("Missing some details");
    expect(row).not.toHaveTextContent(/Cloudflare|403|mystery/);
  });

  it("links a publisher only to an https page", () => {
    const row = item({ ...blocked, publisherUrl: "http://example.gov/" });

    expect(within(row).queryByRole("link")).toBeNull();
    expect(row).toHaveTextContent("We tried: Napa County Elections Division");
  });

  it("reads in Spanish", async () => {
    await i18n.changeLanguage("es");
    const row = item(blocked);

    expect(row).toHaveTextContent(
      "Financiamiento de campañas — Todavía no disponible",
    );
    expect(row).toHaveTextContent(
      "Qué lo impide: el sitio usa una verificación de navegador",
    );
  });
});

describe("SourceLine (#1600)", () => {
  it("credits a source we read, with the day we read it", () => {
    render(<SourceLine sources={[read]} />);

    expect(screen.getByTestId("source-line")).toHaveTextContent(
      "Source: Napa County Board of Supervisors (Legistar) · read Dec 19, 2026",
    );
  });

  it("says when a source hasn't been read recently", () => {
    render(<SourceLine sources={[{ ...read, status: "NOT_READ_RECENTLY" }]} />);

    expect(screen.getByTestId("source-line")).toHaveTextContent(
      "· not read recently",
    );
  });

  it("leaves a source we can't read to the foot section", () => {
    const { container } = render(<SourceLine sources={[blocked]} />);

    expect(container).toBeEmptyDOMElement();
  });
});

describe("CountySourcesSection (#1600)", () => {
  it("lists every kind of data and links the county's full sources page", () => {
    render(<CountySourcesSection fips="06055" sources={[read, blocked]} />);

    expect(
      screen.getByRole("heading", { name: "Where this comes from" }),
    ).toBeInTheDocument();
    expect(screen.getAllByTestId("data-source")).toHaveLength(2);
    expect(
      screen.getByRole("link", { name: "All sources and when we read them" }),
    ).toHaveAttribute("href", "/region/county/06055/sources");
  });

  it("says when the sources couldn't be read", () => {
    render(<CountySourcesSection fips="06055" sources={null} failed />);

    expect(screen.getByRole("status")).toHaveTextContent(
      "We couldn't load where this data comes from.",
    );
  });
});
