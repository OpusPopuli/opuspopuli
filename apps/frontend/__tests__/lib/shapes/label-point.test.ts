import { labelPoint, ringsOf, signedDistance } from "@/lib/shapes/label-point";

const square = "M0 0 10 0 10 10 0 10Z";

describe("ringsOf", () => {
  it("reads each M…Z subpath as a ring", () => {
    expect(ringsOf(`${square}M20 20 30 20 30 30Z`)).toEqual([
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
      ],
      [
        [20, 20],
        [30, 20],
        [30, 30],
      ],
    ]);
  });

  it("reads nothing from an empty or malformed path", () => {
    expect(ringsOf("")).toEqual([]);
    expect(ringsOf("M0 0 1 1Z")).toEqual([]);
    expect(ringsOf("Mfoo bar baz qux 1 2Z")).toEqual([]);
  });
});

describe("signedDistance", () => {
  it("is positive inside and negative outside", () => {
    const rings = ringsOf(square);
    expect(signedDistance([5, 5], rings)).toBe(5);
    expect(signedDistance([15, 5], rings)).toBe(-5);
  });

  it("counts a hole as outside, whichever way it winds", () => {
    const rings = ringsOf(`${square}M3 3 3 7 7 7 7 3Z`);
    expect(signedDistance([5, 5], rings)).toBeLessThan(0);
    expect(signedDistance([1.5, 5], rings)).toBeGreaterThan(0);
  });
});

describe("labelPoint (#1553)", () => {
  it("puts a square's label at its centre", () => {
    const [x, y] = labelPoint(ringsOf(square), 0.01) as [number, number];
    expect(x).toBeCloseTo(5, 1);
    expect(y).toBeCloseTo(5, 1);
  });

  it("keeps the label inside a concave shape, where the box's centre is not", () => {
    // An L: the centre of its box, (5, 5), is outside it.
    const L = ringsOf("M0 0 10 0 10 2 2 2 2 10 0 10Z");
    expect(signedDistance([5, 5], L)).toBeLessThan(0);
    const point = labelPoint(L) as [number, number];
    expect(signedDistance(point, L)).toBeGreaterThan(0);
  });

  it("goes around a hole", () => {
    const ring = ringsOf(`M0 0 20 0 20 10 0 10ZM2 2 12 2 12 8 2 8Z`);
    const point = labelPoint(ring) as [number, number];
    expect(signedDistance(point, ring)).toBeGreaterThan(0);
    expect(point[0]).toBeGreaterThan(12);
  });

  it("chooses the larger part of a shape in pieces", () => {
    const parts = ringsOf(`M0 0 2 0 2 2 0 2ZM10 0 30 0 30 20 10 20Z`);
    const [x] = labelPoint(parts) as [number, number];
    expect(x).toBeGreaterThan(10);
  });

  it("is null with no ring", () => {
    expect(labelPoint([])).toBeNull();
  });

  it("places a label in a long, thin sliver without a grid of its length", () => {
    const sliver = ringsOf("M0 0 100000 0 100000 1 0 1Z");
    const point = labelPoint(sliver) as [number, number];
    expect(signedDistance(point, sliver)).toBeGreaterThan(0);
  });
});
