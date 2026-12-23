import { htmlToReadableText } from "../src/utils/html-to-text";

/**
 * This function decides what the model sees, so its behaviour is worth pinning
 * rather than assumed. The cases below are the ones that matter for civic pages,
 * plus the one deliberate change made when the two byte-identical copies were
 * merged into this one.
 */
describe("htmlToReadableText", () => {
  it("drops script, style and chrome containers with their contents", () => {
    const out = htmlToReadableText(
      "<nav>Home About</nav><script>var x=1</script><style>.a{}</style>" +
        "<p>Assembly Bill 1830</p><footer>Contact us</footer>",
    );

    expect(out).toContain("Assembly Bill 1830");
    expect(out).not.toContain("Home About");
    expect(out).not.toContain("var x=1");
    expect(out).not.toContain(".a{}");
    expect(out).not.toContain("Contact us");
  });

  /**
   * #1382. `<aside>` was stripped as chrome. The California Senate caucus
   * template puts the member's BIOGRAPHY in one, so a 43 KB page reduced to 96
   * characters — the title and a skip link — while the bio sat in the fetched
   * bytes. Re-add the strip and this fails.
   *
   * The markup is the real shape from `sd08.senate.ca.gov`
   * (content hash `14385905b972`), not an invented one.
   */
  it("keeps aside content, which is where a Senate bio lives", () => {
    const out = htmlToReadableText(
      '<aside class="container-fluid clearfix" role="complementary">' +
        '<section class="row region region-featured-bottom-first">' +
        "<p>Senator Ashby was elected in 2022 to represent Sacramento and " +
        "Elk Grove.</p>" +
        "<p>The only woman on the Sacramento City Council for over six " +
        "years.</p>" +
        "</section></aside>",
    );

    expect(out).toContain("elected in 2022");
    expect(out).toContain("Sacramento City Council for over six years");
  });

  // The other half: keeping aside must not become "keep everything". These
  // four are still chrome and still go, contents included.
  it("still drops nav, header, footer, script and style wholesale", () => {
    const out = htmlToReadableText(
      "<nav>Home About</nav>" +
        "<header>Senator Example</header>" +
        "<script>var x=1</script>" +
        "<style>.a{color:red}</style>" +
        "<aside><p>Biography text</p></aside>" +
        "<footer>Contact us</footer>",
    );

    expect(out).toBe("Biography text");
  });

  it("keeps table cell text, having lost the table structure", () => {
    // Recorded as a known limitation, not an aspiration: the ballot-measure
    // status pages are tabular, and this is what survives of them.
    const out = htmlToReadableText(
      "<table><tr><th>Measure</th><th>Signatures</th></tr>" +
        "<tr><td>25-0001</td><td>546,651</td></tr></table>",
    );

    expect(out).toContain("25-0001");
    expect(out).toContain("546,651");
    expect(out).toContain("Signatures");
    // The pairing of header to cell is gone — nothing says 546,651 is a
    // signature count. That is the limitation.
    expect(out).not.toMatch(/<t[dhr]/);
  });

  it("decodes the entities civic pages actually use", () => {
    const out = htmlToReadableText(
      "<p>Ways &amp; Means &nbsp;&mdash;&nbsp; &quot;the People&#39;s&quot; " +
        "&lt;chamber&gt;</p>",
    );

    expect(out).toContain("Ways & Means");
    expect(out).toContain('"the People\'s"');
    expect(out).toContain("<chamber>");
  });

  it("collapses whitespace without gluing words together", () => {
    const out = htmlToReadableText(
      "<p>Second</p>\n\n   <p>Reading</p>\t<span>Third</span>",
    );

    expect(out).toMatch(/Second\s+Reading\s+Third/);
    expect(out).not.toContain("SecondReading");
  });

  /**
   * The one deliberate behaviour change from the copies this replaced.
   *
   * Both originals did `String.fromCharCode(Number(n))` unguarded, so a
   * malformed numeric entity produced `String.fromCharCode(NaN)` — a NUL byte
   * (U+0000) embedded in the prompt. A stray NUL is exactly the kind of byte
   * that makes a model's JSON output unparseable for reasons invisible in a log,
   * and civics extraction hit two unexplained `JSON.parse` failures on
   * 2026-09-24 whose cause was a bad escape in a string.
   *
   * Not claiming that was the cause. Claiming this should not be a candidate.
   */
  describe("numeric entities", () => {
    it("decodes valid ones, including above the BMP", () => {
      expect(htmlToReadableText("<p>&#8212;</p>")).toBe("—");
      // fromCharCode would have truncated this; fromCodePoint does not.
      expect(htmlToReadableText("<p>&#128077;</p>")).toBe("👍");
    });

    it("never emits a NUL byte for a malformed entity", () => {
      const out = htmlToReadableText("<p>&#0; &#99999999999;</p>");

      expect(out).not.toContain("\u0000");
      // The literal text survives instead, which is inspectable.
      expect(out).toContain("&#0;");
    });
  });

  /**
   * The four that measurably reached the prompt across the six California
   * civics pages on 2026-09-26: &rsquo; (16), &ldquo; (12), &rdquo; (12),
   * &mdash; (2). Before this they arrived as literal "&rsquo;" — a page about
   * the "State&rsquo;s Rainy Day Fund" handed the model exactly that.
   */
  describe("named entities", () => {
    it("decodes the ones that actually occur in civic pages", () => {
      const out = htmlToReadableText(
        "<p>State&rsquo;s Fund &mdash; &ldquo;the People&rdquo; &sect;1798</p>",
      );

      expect(out).toBe(
        "State\u2019s Fund \u2014 \u201cthe People\u201d \u00a71798",
      );
      expect(out).not.toContain("&");
    });

    it("leaves an unknown entity literal rather than guessing or dropping it", () => {
      // Visible beats silent: an unhandled name shows up as itself and can be
      // added to the map, instead of vanishing from the prompt.
      const out = htmlToReadableText("<p>a &zzz; b</p>");

      expect(out).toBe("a &zzz; b");
    });

    it("keeps the explicitly handled cases working", () => {
      expect(htmlToReadableText("<p>&amp; &lt; &gt; &quot; &#39;</p>")).toBe(
        "& < > \" '",
      );
    });
  });

  it("returns an empty string for empty input rather than throwing", () => {
    expect(htmlToReadableText("")).toBe("");
  });
});

describe("htmlToReadableText with paragraphs (#1617)", () => {
  const page =
    "<h1>Biography of Lynda Hopkins</h1>\n" +
    "<p>Organic farmer.\n   After graduating from <a href='/x'>Stanford</a>, she\n moved here.</p>" +
    "<div><div><p>She has served\nsince 2016.</p></div></div>" +
    "<ul><li>Farm Trails</li><li>Sonoma West</li></ul>Line one<br/>Line two";

  it("keeps each block as a paragraph, separated by one blank line", () => {
    expect(htmlToReadableText(page, { paragraphs: true })).toBe(
      [
        "Biography of Lynda Hopkins",
        "Organic farmer. After graduating from Stanford, she moved here.",
        "She has served since 2016.",
        "\u2022 Farm Trails",
        "\u2022 Sonoma West",
        "Line one",
        "Line two",
      ].join("\n\n"),
    );
  });

  it("collapses nested block edges to one break, with none at either end", () => {
    expect(
      htmlToReadableText(
        "<div><div><p>A.</p></div></div><div><p>B.</p></div>",
        {
          paragraphs: true,
        },
      ),
    ).toBe("A.\n\nB.");
  });

  it("leaves the default output as it was", () => {
    expect(htmlToReadableText("<p>A.</p>\n<p>B.</p>")).toBe("A.\nB.");
  });

  it("drops an empty list item rather than leaving a bare marker", () => {
    expect(
      htmlToReadableText(
        "<p>Lynda brings:</p><ul><li></li><li>Foresight</li></ul>",
        {
          paragraphs: true,
        },
      ),
    ).toBe("Lynda brings:\n\n\u2022 Foresight");
  });

  it("keeps a list item whose text sits in its own block an item", () => {
    expect(
      htmlToReadableText(
        "<ul><li><p>Chair, Budget</p></li><li><div><p>Member</p></div></li><li></li></ul><p>She farms.</p>",
        { paragraphs: true },
      ),
    ).toBe("\u2022 Chair, Budget\n\n\u2022 Member\n\nShe farms.");
  });

  it("closes the gap an inline tag leaves before punctuation", () => {
    expect(
      htmlToReadableText(
        "<p>Director of <a>Farm Trails</a> , then <b>Farm to Pantry</b>.</p>",
        { paragraphs: true },
      ),
    ).toBe("Director of Farm Trails, then Farm to Pantry.");
  });
});
