import {
  countyCardSvg,
  escapeXml,
  findFontDir,
  fitSize,
  renderCountyCard,
  type CountyCardInput,
} from './county-card';

const input: CountyCardInput = {
  name: 'Del Norte County',
  signaturesRequired: 838,
  electionYear: 2022,
  sourceUrl: 'https://elections.example.gov/sov/19-governor.xlsx',
  legalBasis: { citation: 'Example Elections Code §100' },
  outline: { viewBox: [0, 0, 400, 800], path: 'M0 0H400V800H0Z' },
};

describe('countyCardSvg (#1113)', () => {
  it('states the county, its figure, the law and the record', () => {
    const svg = countyCardSvg(input);
    expect(svg).toContain('>Del Norte County<');
    expect(svg).toContain('>838<');
    expect(svg).toContain('Qualifying is not passing');
    expect(svg).toContain(
      'Example Elections Code §100 · 2022 vote · Source: elections.example.gov',
    );
  });

  it('prints what the figure depends on, never when it was read', () => {
    // A sync that finds the same votes must draw the same card, or every
    // run would move every preview to a new address.
    expect(countyCardSvg(input)).not.toMatch(/retrieved|2026/);
  });

  it('shrinks a long provenance line to fit, rather than run off the card', () => {
    const long = countyCardSvg({
      ...input,
      legalBasis: { citation: 'A'.repeat(120) },
    });
    expect(long).toMatch(/font-size="13"[^>]*>A{120}/);
  });

  it('cites no law it was not given', () => {
    const svg = countyCardSvg({ ...input, legalBasis: null });
    expect(svg).not.toContain('§');
    expect(svg).toContain('>2022 vote · Source: elections.example.gov');
  });

  it('draws the outline only when there is one', () => {
    expect(countyCardSvg(input)).toContain('d="M0 0H400V800H0Z"');
    expect(countyCardSvg({ ...input, outline: null })).not.toContain('<path');
  });

  it('escapes everything it was handed', () => {
    const svg = countyCardSvg({
      ...input,
      name: '<script>&"\'',
      legalBasis: { citation: '</text><image href="x"/>' },
      outline: { viewBox: [0, 0, 1, 1], path: 'M0 0"/><script/>' },
    });
    expect(svg).not.toContain('<script');
    expect(svg).not.toContain('<image');
    expect(svg).toContain('&lt;script&gt;&amp;&quot;&apos;');
  });

  it('skips an outline with no area rather than dividing by zero', () => {
    const svg = countyCardSvg({
      ...input,
      outline: { viewBox: [0, 0, 0, 10], path: 'M0 0Z' },
    });
    expect(svg).not.toContain('<path');
  });
});

describe('fitSize', () => {
  it('shrinks a long name, within its bounds', () => {
    expect(fitSize('Inyo County', 600, 0.5, 72, 44)).toBe(72);
    expect(fitSize('San Luis Obispo County', 600, 0.5, 72, 44)).toBe(54);
    expect(fitSize('x'.repeat(200), 600, 0.5, 72, 44)).toBe(44);
  });
});

describe('escapeXml', () => {
  it('escapes the five XML specials', () => {
    expect(escapeXml(`<a href="x">&'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;&amp;&apos;&lt;/a&gt;',
    );
  });
});

describe('renderCountyCard', () => {
  const fonts = findFontDir();

  it('finds the bundled fonts from the source tree', () => {
    expect(fonts).toMatch(/apps[\\/]backend[\\/]assets[\\/]fonts$/);
  });

  it('draws a 1200×630 PNG, the same bytes every time', async () => {
    const a = await renderCountyCard(input, fonts!);
    const b = await renderCountyCard(input, fonts!);
    expect(a.readUInt32BE(16)).toBe(1200);
    expect(a.readUInt32BE(20)).toBe(630);
    expect(a.equals(b)).toBe(true);
  });

  it('finds nothing from a directory with no fonts above it', () => {
    expect(findFontDir('/')).toBeNull();
  });
});
