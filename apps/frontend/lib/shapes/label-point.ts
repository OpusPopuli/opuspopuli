/**
 * Where to write a district's label on its shape (#1553): the point inside
 * it farthest from its edges, its "pole of inaccessibility". A centre of the
 * bounding box can fall outside a concave district, or on a sliver; this
 * point can't, and it sits where the label has the most room.
 *
 * From the shape's own path data, so the published files need no new field:
 * the region sync writes each ring as `M x y x y … Z` in the frame's viewBox
 * units (shapes/shape-geometry.ts `ringToPath`). Holes and outlying parts
 * are rings like any other; inside is decided even-odd across all of them,
 * which is how a hole is a hole whichever way it winds.
 *
 * The method is Mapbox's polylabel (ISC), written out here rather than
 * added as a dependency: a grid of cells, refined by a priority on how far
 * a cell could still beat the best point found.
 */

export type Point = readonly [number, number];

/** About the most cells the first grid starts with. */
const MAX_SEEDS = 256;
type Ring = readonly Point[];

/** The rings in a path of `M x y x y … Z` subpaths. Anything else: none. */
export function ringsOf(d: string): Ring[] {
  return d
    .split("M")
    .map((part) => part.replace(/Z\s*$/i, "").trim())
    .filter((part) => part !== "")
    .map((part) => {
      const n = part.split(/[\s,]+/).map(Number);
      const ring: Point[] = [];
      for (let i = 0; i + 1 < n.length; i += 2) ring.push([n[i], n[i + 1]]);
      return ring;
    })
    .filter(
      (ring) =>
        ring.length >= 3 && ring.every(([x, y]) => Number.isFinite(x + y)),
    );
}

/** Squared distance from a point to a segment. */
function segmentDistanceSq(p: Point, a: Point, b: Point): number {
  let [x, y] = a;
  let dx = b[0] - x;
  let dy = b[1] - y;
  if (dx !== 0 || dy !== 0) {
    const t = ((p[0] - x) * dx + (p[1] - y) * dy) / (dx * dx + dy * dy);
    if (t > 1) {
      [x, y] = b;
    } else if (t > 0) {
      x += dx * t;
      y += dy * t;
    }
  }
  dx = p[0] - x;
  dy = p[1] - y;
  return dx * dx + dy * dy;
}

/**
 * Distance from a point to the nearest edge: positive inside the shape,
 * negative outside, inside decided even-odd across every ring.
 */
export function signedDistance(p: Point, rings: readonly Ring[]): number {
  let inside = false;
  let nearest = Infinity;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i];
      const b = ring[j];
      if (
        a[1] > p[1] !== b[1] > p[1] &&
        p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]
      ) {
        inside = !inside;
      }
      nearest = Math.min(nearest, segmentDistanceSq(p, a, b));
    }
  }
  return (inside ? 1 : -1) * Math.sqrt(nearest);
}

interface Cell {
  readonly x: number;
  readonly y: number;
  /** Half the cell's side. */
  readonly h: number;
  /** Distance from its centre to the shape's edge. */
  readonly d: number;
  /** The most any point in the cell could be: d + the centre-to-corner. */
  readonly max: number;
}

function cell(x: number, y: number, h: number, rings: readonly Ring[]): Cell {
  const d = signedDistance([x, y], rings);
  return { x, y, h, d, max: d + h * Math.SQRT2 };
}

/** The area-weighted centre of the first ring: a good first guess. */
function centroidCell(rings: readonly Ring[]): Cell {
  const ring = rings[0];
  let area = 0;
  let x = 0;
  let y = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[j];
    const f = ax * by - bx * ay;
    x += (ax + bx) * f;
    y += (ay + by) * f;
    area += f * 3;
  }
  return area === 0
    ? cell(ring[0][0], ring[0][1], 0, rings)
    : cell(x / area, y / area, 0, rings);
}

/**
 * The first cells: squares the size of the shape's shorter side, covering
 * its box, in order of how far each could beat the best point.
 */
function seedCells(
  minX: number,
  minY: number,
  width: number,
  height: number,
  size: number,
  rings: readonly Ring[],
): Cell[] {
  const cells: Cell[] = [];
  const h = size / 2;
  for (let x = minX; x < minX + width; x += size) {
    for (let y = minY; y < minY + height; y += size) {
      cells.push(cell(x + h, y + h, h, rings));
    }
  }
  // A small array kept sorted by `max`: the shapes are a few thousand
  // points and the queue stays short, so no heap is needed.
  return cells.sort((a, b) => a.max - b.max);
}

/** A cell's four quarters, each into the queue in its place. */
function split(parent: Cell, rings: readonly Ring[], queue: Cell[]): void {
  const half = parent.h / 2;
  for (const [dx, dy] of [
    [-half, -half],
    [half, -half],
    [-half, half],
    [half, half],
  ]) {
    const child = cell(parent.x + dx, parent.y + dy, half, rings);
    const at = queue.findIndex((c) => c.max > child.max);
    queue.splice(at === -1 ? queue.length : at, 0, child);
  }
}

/**
 * The pole of inaccessibility of a shape's rings, to within `precision`
 * viewBox units (by default a hundredth of its larger side). Null with no
 * ring to place it in.
 */
export function labelPoint(
  rings: readonly Ring[],
  precision?: number,
): Point | null {
  if (rings.length === 0) return null;
  const xs = rings.flatMap((r) => r.map((p) => p[0]));
  const ys = rings.flatMap((r) => r.map((p) => p[1]));
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const width = Math.max(...xs) - minX;
  const height = Math.max(...ys) - minY;
  // The first grid's cells are squares of the shorter side; for a long,
  // thin shape that is a great many, so they are never smaller than a
  // grid of about MAX_SEEDS covering the box would make them.
  const size = Math.max(
    Math.min(width, height),
    Math.sqrt((width * height) / MAX_SEEDS),
  );
  const tolerance = precision ?? Math.max(width, height) / 100;
  if (width === 0 || height === 0) return [minX, minY];

  let best = centroidCell(rings);
  const box = cell(minX + width / 2, minY + height / 2, 0, rings);
  if (box.d > best.d) best = box;

  const queue = seedCells(minX, minY, width, height, size, rings);
  while (queue.length > 0) {
    const next = queue.pop() as Cell;
    if (next.d > best.d) best = next;
    if (next.max - best.d > tolerance) split(next, rings, queue);
  }
  return [best.x, best.y];
}
