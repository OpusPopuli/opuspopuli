import { useMemo } from "react";
import { cn } from "@/lib/ui/cn";
import { labelPoint, ringsOf } from "@/lib/shapes/label-point";

/**
 * Draws ready-made SVG path data (#1498). No map library, no projection and
 * no geometry in the bundle: the region sync built the paths in the frame's
 * viewBox units (#1475), and this lays them out.
 *
 * It renders the same on the server and in the browser: its one hook only
 * memoises where the labels go, worked out from the paths alike on both. It is always `aria-hidden`: a map is a picture of
 * information the page also gives as text (decision 5 in
 * docs/plans/county-map-first.md), never the only way to it.
 */

export type ShapeTone = "land" | "district" | "highlight";

export interface ShapeItem {
  readonly id: string;
  readonly d: string;
  readonly tone: ShapeTone;
  /**
   * A short label written inside the shape, at its most interior point
   * (#1553): a district's number. The map stays `aria-hidden`, so whatever a
   * label says must also be said in text beside it.
   */
  readonly label?: string;
}

export interface ShapesProps {
  /** [minX, minY, width, height]. */
  readonly viewBox: readonly number[];
  /** Drawn in order, so later items sit on top. Empty paths are skipped. */
  readonly items: readonly ShapeItem[];
  readonly className?: string;
}

const TONE: Record<ShapeTone, string> = {
  land: "fill-surface-sunk stroke-content-dim",
  district: "fill-transparent stroke-content-dim",
  highlight: "fill-accent stroke-content",
};

export function Shapes({ viewBox, items, className }: ShapesProps) {
  if (viewBox.length !== 4) return null;
  const [, , width, height] = viewBox;
  const labelled = items.filter((item) => item.label && item.d !== "");
  return (
    <svg
      viewBox={viewBox.join(" ")}
      aria-hidden="true"
      focusable="false"
      // The frame's own ratio, so the box never letterboxes or crops.
      style={{ aspectRatio: `${width} / ${height}` }}
      className={cn("block h-auto w-full", className)}
      data-testid="shapes"
    >
      {items
        .filter((item) => item.d !== "")
        .map((item) => (
          <path
            key={`${item.tone}:${item.id}`}
            d={item.d}
            className={TONE[item.tone]}
            strokeWidth={1}
            strokeLinejoin="round"
            // A hairline at any size: the viewBox scales, the stroke doesn't.
            vectorEffect="non-scaling-stroke"
            data-tone={item.tone}
          />
        ))}
      {labelled.length > 0 && (
        <Labels items={labelled} size={Math.min(width, height)} />
      )}
    </svg>
  );
}

/**
 * The labels, each at its shape's pole of inaccessibility, sized to the
 * frame and haloed in the page's surface so a line under it can't cut it.
 */
function Labels({
  items,
  size,
}: Readonly<{ items: readonly ShapeItem[]; size: number }>) {
  // Keyed on what decides the placement, not on the array, which the
  // caller builds afresh each render: the search runs once per drawing.
  const key = items
    .map((item) => `${item.id}\u0000${item.label}\u0000${item.d}`)
    .join("\u0001");
  const placed = useMemo(
    () =>
      items.flatMap((item) => {
        const at = labelPoint(ringsOf(item.d));
        return at ? [{ id: item.id, label: item.label as string, at }] : [];
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` is `items`' content
    [key],
  );
  const fontSize = size * 0.06;
  return (
    <g
      className="fill-content stroke-surface font-sans font-bold"
      style={{ fontSize }}
      textAnchor="middle"
      dominantBaseline="central"
      strokeWidth={fontSize * 0.18}
      paintOrder="stroke"
      strokeLinejoin="round"
    >
      {placed.map(({ id, label, at }) => (
        <text key={id} x={at[0]} y={at[1]} data-label={label}>
          {label}
        </text>
      ))}
    </g>
  );
}
