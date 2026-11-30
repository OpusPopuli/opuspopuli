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
      <dl className="mt-3 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
        {county.population !== null && (
          <>
            <dt className="text-content-dim">{t("preview.population")}</dt>
            <dd className="text-right tabular-nums text-content">
              {nf.format(county.population)}
            </dd>
          </>
        )}
        <dt className="text-content-dim">{t("preview.signatures")}</dt>
        <dd className="text-right tabular-nums text-content">
          {nf.format(county.signaturesRequired)}
        </dd>
      </dl>
      <p className="mt-3 text-xs text-content-dim">
        <SourceLink
          source={{
            name: t("preview.source"),
            url: county.sourceUrl,
            retrievedAt: county.retrievedAt,
          }}
        >
          {t("preview.source")}
        </SourceLink>
        {", "}
        {retrievedOn(county.retrievedAt)}
      </p>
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
