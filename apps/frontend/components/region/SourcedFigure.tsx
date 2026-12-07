"use client";

import { useTranslation } from "react-i18next";
import { SourceLink } from "@/components/map/ShapeSources";
import { useDates } from "@/lib/use-dates";

export interface FigureSource {
  readonly url: string;
  readonly date: string | null;
  /** What the date means: the moment the figure describes, or when the
   *  record was read. They differ, and the reader should know which. */
  readonly dateKind: "asOf" | "retrieved";
}

/**
 * One figure with its own record (plan §3), as a `dt` and two `dd`s inside
 * a `dl`: the value, and where it comes from. Population and the vote totals
 * behind the signature count are separate publications, so each is cited
 * by its own link and date rather than under one shared line.
 */
export function SourcedFigure({
  label,
  value,
  source,
}: Readonly<{
  label: string;
  value: string;
  source: FigureSource;
}>) {
  const { retrievedOn } = useDates();
  const { t } = useTranslation("map");
  return (
    // A dt with two dd's: the value, and where it comes from.
    <div className="grid grid-cols-[1fr_auto] gap-x-4">
      <dt className="text-content-dim">{label}</dt>
      <dd className="text-right tabular-nums text-content">{value}</dd>
      <dd className="col-span-2 text-xs text-content-dim">
        <SourceLink source={{ name: label, url: source.url, retrievedAt: "" }}>
          {t("preview.source")}
          <span className="sr-only">
            {" "}
            {t("preview.sourceFor", { figure: label })}
          </span>
        </SourceLink>
        {source.date && (
          <>
            {", "}
            {t(`preview.${source.dateKind}`, {
              date: retrievedOn(source.date),
            })}
          </>
        )}
      </dd>
    </div>
  );
}
