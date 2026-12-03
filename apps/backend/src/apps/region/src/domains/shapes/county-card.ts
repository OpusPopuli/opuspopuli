import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * A county's share card (#1113): the picture a link preview shows. It states
 * one figure, the signatures a county initiative needs, with the law and the
 * record it comes from, beside the county's outline.
 *
 * Drawn here, in the region sync, rather than on the frontend's Worker: the
 * figures change only when a sync does, so the card is published once with
 * the shapes and named by a hash of its bytes. A changed threshold is a new
 * address, so no preview anywhere can keep showing the old figure.
 *
 * Public records only. Nothing here may come from a reader.
 */

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;

export interface CountyCardInput {
  /** "Del Norte County". */
  name: string;
  signaturesRequired: number;
  /** The election the vote total describes. */
  electionYear: number;
  sourceUrl: string;
  /** The statute, as the region declares it. Left out when unknown. */
  legalBasis: { citation: string } | null;
  /** The county's outline in its own frame, when shapes are built. */
  outline: { viewBox: number[]; path: string } | null;
}

const INK = '#1a1714';
const DIM = '#6d6961';
const PAPER = '#fafaf8';
const SUNK = '#edeae3';
const GOLD = '#e8c000';

const SANS = 'Inter';
const SERIF = 'Playfair Display';

const LEFT = 88;
/** The shape's box, right of the text. */
const SHAPE_BOX = { x: 780, y: 70, width: 350, height: 430 } as const;

/** Outline width on the card, in pixels, whatever the frame's units. */
const OUTLINE_PX = 2.5;

const FONT_FILES = [
  'Inter-Regular.ttf',
  'Inter-SemiBold.ttf',
  'Inter-Bold.ttf',
  'PlayfairDisplay.ttf',
] as const;

/**
 * `apps/backend/assets/fonts`, found by walking up from this file, so the
 * same lookup works from `src` under Jest and from any service's `dist`.
 * Null when the fonts aren't there: the caller skips the cards.
 */
export function findFontDir(from: string = __dirname): string | null {
  let dir = from;
  for (;;) {
    const candidate = join(dir, 'assets', 'fonts');
    if (FONT_FILES.every((f) => existsSync(join(candidate, f)))) {
      return candidate;
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** The card as SVG. Exported for tests: the PNG is this, rasterised. */
export function countyCardSvg(input: CountyCardInput): string {
  const nf = new Intl.NumberFormat('en-US');
  const textWidth = input.outline ? SHAPE_BOX.x - LEFT - 40 : 1024;
  const nameSize = fitSize(input.name, textWidth, 0.5, 72, 44);
  const figure = nf.format(input.signaturesRequired);
  const figureSize = fitSize(figure, textWidth, 0.62, 150, 96);

  // What the figure depends on, not when it was last read: a sync that
  // finds the same votes must draw the same bytes, or every run would move
  // every card to a new address and prune the ones already shared.
  const provenance = [
    input.legalBasis?.citation,
    `${input.electionYear} vote · Source: ${hostOf(input.sourceUrl)}`,
  ]
    .filter(Boolean)
    .join(' · ');
  const provenanceSize = fitSize(provenance, textWidth, 0.52, 19, 13);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}">`,
    `<rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="${PAPER}"/>`,
    `<rect width="14" height="${CARD_HEIGHT}" fill="${GOLD}"/>`,
    text(LEFT, 112, 'SIGNATURES FOR A COUNTY MEASURE', {
      family: SANS,
      size: 22,
      weight: 600,
      fill: DIM,
      spacing: 2,
    }),
    text(LEFT, 112 + 24 + nameSize, input.name, {
      family: SERIF,
      size: nameSize,
      fill: INK,
    }),
    text(LEFT, 340, figure, {
      family: SANS,
      size: figureSize,
      weight: 700,
      fill: INK,
    }),
    text(LEFT, 420, 'signatures put a measure on the county ballot.', {
      family: SANS,
      size: 28,
      fill: INK,
    }),
    text(LEFT, 460, 'Qualifying is not passing: the voters decide.', {
      family: SANS,
      size: 24,
      fill: DIM,
    }),
    text(LEFT, 556, provenance, {
      family: SANS,
      size: provenanceSize,
      fill: DIM,
    }),
    text(LEFT, 596, 'Opus Populi', {
      family: SERIF,
      size: 26,
      fill: INK,
    }),
    input.outline ? shape(input.outline) : '',
    '</svg>',
  ].join('');
}

/**
 * The card as PNG, drawn with the bundled fonts only. On the libuv pool, so
 * a publish's 58 cards don't hold the service's event loop.
 *
 * The renderer is a native binding, loaded here on first use rather than
 * with the module: an image missing it then publishes the shapes without
 * cards (the publisher catches this), instead of failing the service at boot.
 */
export async function renderCountyCard(
  input: CountyCardInput,
  fontDir: string,
): Promise<Buffer> {
  const { renderAsync } = await import('@resvg/resvg-js');
  const image = await renderAsync(countyCardSvg(input), {
    fitTo: { mode: 'width', value: CARD_WIDTH },
    font: {
      // The container's fonts would make the card differ by host, and so its
      // hash: only these.
      loadSystemFonts: false,
      fontFiles: FONT_FILES.map((f) => join(fontDir, f)),
      defaultFontFamily: SANS,
    },
  });
  return image.asPng();
}

/** The outline, scaled into the shape box and centred. */
function shape(outline: { viewBox: number[]; path: string }): string {
  const [minX, minY, width, height] = outline.viewBox;
  if (!(width > 0 && height > 0)) return '';
  const scale = Math.min(SHAPE_BOX.width / width, SHAPE_BOX.height / height);
  const stroke = round(OUTLINE_PX / scale);
  return (
    `<svg x="${SHAPE_BOX.x}" y="${SHAPE_BOX.y}" width="${SHAPE_BOX.width}" height="${SHAPE_BOX.height}" ` +
    `viewBox="${minX} ${minY} ${width} ${height}" preserveAspectRatio="xMidYMid meet">` +
    `<path d="${escapeXml(outline.path)}" fill="${SUNK}" stroke="${INK}" stroke-width="${stroke}" stroke-linejoin="round"/>` +
    '</svg>'
  );
}

interface TextStyle {
  family: string;
  size: number;
  fill: string;
  weight?: number;
  spacing?: number;
}

function text(x: number, y: number, value: string, style: TextStyle): string {
  const weight = style.weight ? ` font-weight="${style.weight}"` : '';
  const spacing = style.spacing ? ` letter-spacing="${style.spacing}"` : '';
  return (
    `<text x="${x}" y="${y}" font-family="${style.family}" font-size="${style.size}"` +
    `${weight}${spacing} fill="${style.fill}">${escapeXml(value)}</text>`
  );
}

/**
 * The largest size, from `max` down to `min`, at which `value` fits `width`,
 * estimating each character at `em` of the size. An estimate is enough: the
 * bounds keep every real county name on the card.
 */
export function fitSize(
  value: string,
  width: number,
  em: number,
  max: number,
  min: number,
): number {
  const fits = Math.floor(width / (Math.max(value.length, 1) * em));
  return Math.max(min, Math.min(max, fits));
}

export function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}
