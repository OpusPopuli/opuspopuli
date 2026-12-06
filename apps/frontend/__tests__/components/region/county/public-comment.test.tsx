import { fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import "@/lib/i18n";
import { PublicComment } from "@/components/region/county/PublicComment";
import type { MeetingPublicComment } from "@/lib/graphql/counties";

const COMMENT: MeetingPublicComment = {
  text: [
    "PUBLIC COMMENT: Comment in person, or in writing before the meeting to clerk@county.example.gov.",
    "2. JOIN THE WEBINAR:",
    "Registration Link: https://webinar.example.com/register/abc123",
  ].join("\n"),
  sourceUrl: "https://meetings.example.gov/agenda/1.pdf",
  retrievedAt: "2026-12-06T10:00:00.000Z",
  language: "en",
};

describe("PublicComment (#1495)", () => {
  it("quotes the agenda's words, a paragraph to a line, marked with its language", () => {
    render(<PublicComment comment={COMMENT} />);
    expect(
      screen.getByRole("heading", { level: 4, name: "How to comment" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "In the county's own words, from this meeting's agenda:",
      ),
    ).toBeInTheDocument();
    const quote = screen
      .getByTestId("public-comment")
      .querySelector("blockquote") as HTMLElement;
    expect(quote).toHaveAttribute("lang", "en");
    expect(quote).toHaveAttribute("cite", COMMENT.sourceUrl);
    expect(quote.querySelectorAll("p")).toHaveLength(3);
    expect(quote.querySelectorAll("p")[0]).toBeVisible();
    expect(quote.querySelectorAll("p")[1]).not.toBeVisible();
    expect(quote).toHaveTextContent(
      "PUBLIC COMMENT: Comment in person, or in writing before the meeting to clerk@county.example.gov.",
    );
  });

  it("opens the rest of the agenda's instructions from a disclosure button", () => {
    render(<PublicComment comment={COMMENT} />);
    const button = screen.getByRole("button", {
      name: "Show the agenda's full instructions",
    });
    expect(button).toHaveAttribute("aria-expanded", "false");
    const rest = document.getElementById(
      button.getAttribute("aria-controls") as string,
    );
    expect(rest).not.toBeVisible();
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(button).toHaveTextContent("Show less");
    expect(rest).toBeVisible();
  });

  it("has no button for a passage of one paragraph", () => {
    render(
      <PublicComment
        comment={{ ...COMMENT, text: "PUBLIC COMMENT: Speak in person." }}
      />,
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("lets a reader follow the webinar link and write to the address", () => {
    render(<PublicComment comment={COMMENT} />);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Show the agenda's full instructions",
      }),
    );
    const webinar = screen.getByRole("link", {
      name: "https://webinar.example.com/register/abc123",
    });
    expect(webinar).toHaveAttribute("target", "_blank");
    expect(webinar).toHaveAttribute("rel", "noopener noreferrer");
    expect(
      screen.getByRole("link", { name: "clerk@county.example.gov" }),
    ).toHaveAttribute("href", "mailto:clerk@county.example.gov");
  });

  it("cites the agenda and the day it was read", () => {
    render(<PublicComment comment={COMMENT} />);
    expect(
      screen.getByRole("link", { name: /Meeting agenda/ }),
    ).toHaveAttribute("href", COMMENT.sourceUrl);
    expect(screen.getByText(/retrieved Dec 6, 2026/)).toBeInTheDocument();
  });

  it("marks no language the region doesn't name", () => {
    render(<PublicComment comment={{ ...COMMENT, language: null }} />);
    expect(
      screen.getByTestId("public-comment").querySelector("blockquote"),
    ).not.toHaveAttribute("lang");
  });

  it("frames the agenda's words in Spanish for a Spanish reader, leaving them as written", async () => {
    const i18n = (await import("@/lib/i18n")).default;
    await i18n.changeLanguage("es");
    try {
      render(<PublicComment comment={COMMENT} />);
      const block = screen.getByTestId("public-comment");
      expect(
        within(block).getByRole("heading", {
          name: "Cómo hacer un comentario público",
        }),
      ).toBeInTheDocument();
      expect(block.querySelector("blockquote")).toHaveAttribute("lang", "en");
      expect(within(block).getByText(/^PUBLIC COMMENT:/)).toBeInTheDocument();
    } finally {
      await i18n.changeLanguage("en");
    }
  });
});
