/**
 * Pure geometry for the shapes step (#1475). Backend only: `topojson-*`
 * never reaches a browser, which receives finished SVG path data.
 *
 * Input geometry is already projected by PostGIS to the region config's
 * `displayProjection` (a projected CRS in metres) and rounded to whole
 * metres, so everything here is planar arithmetic on metres.
 */
import type {
  Feature,
  FeatureCollection,
  Geometry,
  MultiPolygon,
  Polygon,
  Position,
} from 'geojson';
import { feature } from 'topojson-client';
import { topology } from 'topojson-server';
import { presimplify, simplify } from 'topojson-simplify';
import type {
  GeometryCollection,
  Objects,
  Topology,
} from 'topojson-specification';

export type Bbox = readonly [number, number, number, number];

/** [minX, minY, width, height] in drawing units. */
export type ViewBox = readonly [number, number, number, number];

export interface Fit {
  viewBox: ViewBox;
  /** Metres → viewBox units, with y flipped so north is up. */
  project: (p: Position) => [number, number];
  /** Metres per viewBox unit. */
  unit: number;
}

/**
 * Fit a bbox in metres into a viewBox `width` units wide, keeping its
 * aspect, with `pad` units of margin. Coordinates round to whole units: at
 * 1,000 wide a unit is ~1 km statewide and ~50 m across a small county,
 * finer than any screen draws them.
 */
export function fitBbox(bbox: Bbox, width = 1000, pad = 4): Fit {
  const [minX, minY, maxX, maxY] = bbox;
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const positive = (n: number) => Number.isFinite(n) && n > 0;
  if (!positive(spanX) || !positive(spanY)) {
    throw new Error(`Cannot fit an empty bbox: ${bbox.join(',')}`);
  }
  const scale = (width - 2 * pad) / spanX;
  const height = Math.ceil(spanY * scale + 2 * pad);
  return {
    viewBox: [0, 0, width, height],
    unit: 1 / scale,
    project: ([x, y]) => [
      Math.round((x - minX) * scale + pad),
      Math.round((maxY - y) * scale + pad),
    ],
  };
}

function eachPosition(geometry: Geometry, visit: (p: Position) => void): void {
  switch (geometry.type) {
    case 'Polygon':
      geometry.coordinates.forEach((ring) => ring.forEach(visit));
      break;
    case 'MultiPolygon':
      geometry.coordinates.forEach((poly) =>
        poly.forEach((ring) => ring.forEach(visit)),
      );
      break;
    case 'GeometryCollection':
      geometry.geometries.forEach((g) => eachPosition(g, visit));
      break;
    default:
      // Points and lines carry no area; a boundary layer never holds one.
      break;
  }
}

export function bboxOf(geometries: Geometry[]): Bbox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  geometries.forEach((g) =>
    eachPosition(g, ([x, y]) => {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }),
  );
  return [minX, minY, maxX, maxY];
}

/**
 * One ring as `M x y x y … Z`. After M, further pairs are implicit line-tos,
 * which keeps the files small. Points that round onto their neighbour are
 * dropped, and a ring with fewer than three distinct points left (an islet
 * smaller than a unit) is skipped rather than drawn as a speck.
 */
export function ringToPath(
  ring: Position[],
  project: Fit['project'],
): string | null {
  const points: [number, number][] = [];
  for (const position of ring) {
    const p = project(position);
    const last = points.at(-1);
    if (!last || last[0] !== p[0] || last[1] !== p[1]) points.push(p);
  }
  const [first] = points;
  const closing = points.length > 1 ? points.at(-1) : undefined;
  if (closing && closing[0] === first[0] && closing[1] === first[1]) {
    points.pop();
  }
  if (points.length < 3) return null;
  return `M${points.map((p) => p.join(' ')).join(' ')}Z`;
}

function polygonsOf(geometry: Geometry | null): Position[][][] {
  if (geometry?.type === 'Polygon') return [(geometry as Polygon).coordinates];
  if (geometry?.type === 'MultiPolygon') {
    return (geometry as MultiPolygon).coordinates;
  }
  return [];
}

export function geometryToPath(
  geometry: Geometry | null,
  project: Fit['project'],
): string {
  return polygonsOf(geometry)
    .flatMap((rings) => rings.map((ring) => ringToPath(ring, project)))
    .filter((d): d is string => d !== null)
    .join('');
}

/**
 * The smallest triangle area (m²) worth keeping for a drawing whose units
 * are `unit` metres: a vertex that moves the line by less than `tolerance`
 * units is invisible, so it goes.
 */
export function minAreaFor(unit: number, tolerance = 0.5): number {
  return (unit * tolerance) ** 2;
}

/**
 * Simplify several layers as one topology, so a border two areas share is a
 * single arc, simplified once. Two counties' copies of their common border
 * can then never drift apart into a hairline gap, which is what simplifying
 * each county on its own produced.
 */
export function simplifyTogether<K extends string>(
  layers: Record<K, FeatureCollection>,
  minArea: number,
): Record<K, Feature[]> {
  // The typings disagree on property shapes (`{}` against GeoJSON's
  // nullable properties); the data is the same object either way.
  const topo = topology(layers) as unknown as Topology<Objects<object>>;
  const simplified = simplify(presimplify(topo), minArea);
  const out = {} as Record<K, Feature[]>;
  (Object.keys(layers) as K[]).forEach((key) => {
    const object = simplified.objects[key] as GeometryCollection;
    const collection = feature(
      simplified,
      object,
    ) as unknown as FeatureCollection;
    out[key] = collection.features;
  });
  return out;
}

/**
 * A part farther from the county's main body than this share of the main
 * body's size (√area) is drawn in an inset, not framed with it (#1498, plan
 * Q15). Measured on California's multi-part counties: the Farallones (3.98),
 * San Nicolas (1.42), Santa Barbara Island (1.31) and San Clemente (0.78)
 * clear it; Catalina (0.31) and the northern Channel Islands (≤ 0.54) stay.
 */
export const OUTLYING_DISTANCE = 0.6;

function outerRingArea(polygon: Position[][]): number {
  const ring = polygon[0] ?? [];
  let twice = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    twice += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return Math.abs(twice) / 2;
}

const polygonBbox = (polygon: Position[][]): Bbox =>
  bboxOf([{ type: 'Polygon', coordinates: polygon }]);

/** The gap between two boxes; 0 when they touch or overlap. */
function bboxGap(a: Bbox, b: Bbox): number {
  const dx = Math.max(0, Math.max(a[0], b[0]) - Math.min(a[2], b[2]));
  const dy = Math.max(0, Math.max(a[1], b[1]) - Math.min(a[3], b[3]));
  return Math.hypot(dx, dy);
}

function unionBbox(boxes: Bbox[]): Bbox {
  return [
    Math.min(...boxes.map((b) => b[0])),
    Math.min(...boxes.map((b) => b[1])),
    Math.max(...boxes.map((b) => b[2])),
    Math.max(...boxes.map((b) => b[3])),
  ];
}

export interface OutlyingSplit {
  /** What the main frame should cover. */
  main: Bbox;
  /** What the inset should cover, or null when nothing is far enough out. */
  outlying: Bbox | null;
}

/**
 * Which part of an outline is its main body, and whether any part lies far
 * enough from it to go in an inset. The gap between bounding boxes never
 * exceeds the true distance, so this errs towards keeping a part in the
 * main frame.
 */
export function splitOutlying(
  outline: Geometry,
  threshold = OUTLYING_DISTANCE,
): OutlyingSplit {
  const parts = polygonsOf(outline);
  if (parts.length < 2) return { main: bboxOf([outline]), outlying: null };
  const areas = parts.map(outerRingArea);
  const mainIndex = areas.indexOf(Math.max(...areas));
  const mainBox = polygonBbox(parts[mainIndex]);
  const limit = threshold * Math.sqrt(areas[mainIndex]);
  const boxes = parts.map(polygonBbox);
  const far = boxes.filter(
    (box, i) => i !== mainIndex && bboxGap(box, mainBox) > limit,
  );
  if (far.length === 0) return { main: bboxOf([outline]), outlying: null };
  const near = boxes.filter((box) => !far.includes(box));
  return { main: unionBbox(near), outlying: unionBbox(far) };
}

const insideBbox = ([x, y]: Position, box: Bbox): boolean =>
  x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3];

/**
 * A geometry's polygons, divided between the main frame and the inset by
 * where each one's centre falls. Either side is null when it gets none.
 */
export function partitionByInset(
  geometry: Geometry,
  split: { main: Bbox; outlying: Bbox },
): { main: Geometry | null; inset: Geometry | null } {
  const main: Position[][][] = [];
  const inset: Position[][][] = [];
  for (const polygon of polygonsOf(geometry)) {
    const box = polygonBbox(polygon);
    const centre: Position = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
    const toInset =
      insideBbox(centre, split.outlying) && !insideBbox(centre, split.main);
    (toInset ? inset : main).push(polygon);
  }
  const multi = (polygons: Position[][][]): Geometry | null =>
    polygons.length ? { type: 'MultiPolygon', coordinates: polygons } : null;
  return { main: multi(main), inset: multi(inset) };
}
