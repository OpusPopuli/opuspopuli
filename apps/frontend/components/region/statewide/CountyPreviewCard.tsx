"use client";

import Link from "next/link";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { CountyThreshold } from "@/lib/graphql/counties";
import { countyHref } from "@/lib/region/counties";
import { retrievedOn, SourceLink } from "@/components/map/ShapeSources";
import { useCountyLabel } from "./useCountyLabel";

/**
 * The county under the reader's pointer or focus (#1476): its name, its
 * population and the signatures a county initiative needs, each from the
 * record they're published in, and the way into the county.
 *
 * Only what the record carries is shown (plan §3): a county without a
 * population figure gets no population row, not a placeholder.
 */
export function CountyPreviewCard({
  county,
}: Readonly<{ county: CountyThreshold | null }>) {
  const { t, i18n } = useTranslation("map");
  const label = useCountyLabel();
  const nf = useMemo(
    () => new Intl.NumberFormat(i18n.language),
    [i18n.language],
  );

  if (!county) {
    return (
      <div
        className="rounded-lg border border-line bg-surface p-5 text-sm text-content-dim"
        data-testid="county-preview"
      >
        {t("preview.prompt")}
      </div>
    );
  }

  const name = label(county.name);
  return (
    <div
      className="rounded-lg border border-line bg-surface p-5"
      data-testid="county-preview"
    >
      <h2 className="font-serif text-xl text-content">{name}</h2>
      <dl className="mt-3 space-y-3 text-sm">
        {county.population !== null && county.populationSource && (
          <Figure
            label={t("preview.population")}
            value={nf.format(county.population)}
            source={{
              url: county.populationSource,
              date: county.populationAsOf ?? null,
              dateKind: "asOf",
            }}
          />
        )}
        <Figure
          label={t("preview.signatures")}
          value={nf.format(county.signaturesRequired)}
          source={{
            url: county.sourceUrl,
            date: county.retrievedAt,
            dateKind: "retrieved",
          }}
        />
      </dl>
      <Link
        href={countyHref(county.fips)}
        // Changes with every county the pointer crosses (#1174).
        prefetch={false}
        className="mt-4 inline-block font-semibold text-content underline underline-offset-2"
      >
        {t("preview.open", { name })}
      </Link>
    </div>
  );
}

/**
 * One figure with its own record (plan §3). Population and the vote totals
 * behind the signature count are separate publications, so each is cited
 * by its own link and date rather than under one shared line.
 */
function Figure({
  label,
  value,
  source,
}: Readonly<{
  label: string;
  value: string;
  source: {
    url: string;
    date: string | null;
    /** What the date means: the moment the figure describes, or when the
     *  record was read. They differ, and the reader should know which. */
    dateKind: "asOf" | "retrieved";
  };
}>) {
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
