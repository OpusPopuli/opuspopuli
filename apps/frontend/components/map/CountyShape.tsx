"use client";

import { useTranslation } from "react-i18next";
import type { CountyShapes, MapShape } from "@/lib/shapes";
import { ShapeSources, SourceLink, distinctSources } from "./ShapeSources";
import { Shapes, type ShapeItem } from "./Shapes";
import { districtNumber } from "@/lib/region-stack";

export interface CountyShapeProps {
  readonly shapes: CountyShapes;
  /** The reader's own district, filled. Only ever their home county's. */
  readonly highlightId?: string;
}

/**
 * One county drawn from its stored shapes (#1498): the outline, its
 * districts, each numbered, the parts far offshore in an inset, and where
 * the lines come from. When the districts don't fit the outline within
 * tolerance, a one-line note says the map is a best effort (R5) and links
 * its source.
 *
 * The reader's own district, when it is drawn here, is filled and said in
 * words beside the map, with a legend (#1553): the map is `aria-hidden`, so
 * the words are how everyone learns it.
 */
export function CountyShape({ shapes, highlightId }: CountyShapeProps) {
  const { t } = useTranslation("region");
  const district = shapes.districts[0];
  const bestEffort = shapes.fit?.bestEffort === true;
  const yours = shapes.districts.find(
    (shape) => shape.jurisdictionId === highlightId,
  );

  return (
    <figure className="mx-auto w-full max-w-[420px]">
      <div className="flex items-end gap-3" aria-hidden="true">
        <Shapes
          viewBox={shapes.viewBox}
          items={itemsFor(shapes, "path", highlightId)}
          className="min-w-0 flex-1"
        />
        {shapes.inset && (
          <div className="w-1/4 shrink-0 border border-line p-1">
            <Shapes
              viewBox={shapes.inset.viewBox}
              items={itemsFor(shapes, "insetPath", highlightId)}
            />
            <p className="mt-1 text-center text-[11px] leading-tight text-content-dim">
              {t("shapes.inset")}
            </p>
          </div>
        )}
      </div>
      {yours && <YourDistrict shape={yours} />}
      <figcaption className="mt-3 space-y-1 text-xs text-content-dim">
        {bestEffort && district && (
          <p data-testid="shapes-best-effort">
            {t("shapes.bestEffort")}{" "}
            <SourceLink source={district.source}>
              {t("shapes.bestEffortSource")}
            </SourceLink>
          </p>
        )}
        <ShapeSources
          sources={distinctSources([shapes.outline, ...shapes.districts])}
        />
      </figcaption>
    </figure>
  );
}

function itemsFor(
  shapes: CountyShapes,
  key: "path" | "insetPath",
  highlightId: string | undefined,
): ShapeItem[] {
  const d = (shape: MapShape) => shape[key] ?? "";
  return [
    { id: shapes.outline.jurisdictionId, d: d(shapes.outline), tone: "land" },
    ...shapes.districts.map(
      (shape): ShapeItem => ({
        id: shape.jurisdictionId,
        d: d(shape),
        tone: shape.jurisdictionId === highlightId ? "highlight" : "district",
        // Numbered on the main map only: the inset's parts are too small.
        label: key === "path" ? districtNumber(shape.name) : undefined,
      }),
    ),
  ];
}

/** "You're in District 3", and the legend for the fill that shows it. */
function YourDistrict({ shape }: Readonly<{ shape: MapShape }>) {
  const { t } = useTranslation("region");
  const number = districtNumber(shape.name);
  return (
    <div className="mt-3 space-y-2" data-testid="your-district">
      <p className="text-sm font-semibold text-content">
        {number
          ? t("shapes.youAreIn", { number })
          : t("shapes.youAreInNamed", { name: shape.name })}
      </p>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-content-dim">
        <li className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="inline-block h-3 w-3 rounded-sm border border-content bg-accent"
          />
          {t("shapes.yourDistrict")}
        </li>
        <li className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="inline-block h-3 w-3 rounded-sm border border-content-dim bg-surface-sunk"
          />
          {t("shapes.otherDistricts")}
        </li>
      </ul>
    </div>
  );
}
