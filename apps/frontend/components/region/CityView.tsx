"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import { countyHref } from "@/lib/region/counties";
import { findByType } from "@/lib/region-stack";
import { useJurisdictions } from "@/components/region/JurisdictionsContext";
import { useCountyLabel } from "@/components/region/statewide/useCountyLabel";
import { ViewHeading } from "@/components/ui/ViewHeading";
import { LevelNav } from "@/components/region/LevelNav";

/**
 * City & town, down a level (#1478, decision 3). Cities aren't in the record
 * yet, so this says "Coming later" as plain text, not a disabled control, and
 * what the county already does for city residents. The one place a section
 * without a source is shown (Q13).
 */
export function CityView() {
  const { t } = useTranslation("map");
  const label = useCountyLabel();
  const { jurisdictions } = useJurisdictions();
  const home = findByType(jurisdictions, "COUNTY")?.jurisdiction;

  return (
    <>
      <LevelNav current="CITY" />
      <ViewHeading className="font-serif text-3xl text-content">
        {t("city.title")}
      </ViewHeading>
      <p className="mt-4 font-semibold text-content">{t("city.comingLater")}</p>
      <p className="mt-2 text-content-dim">{t("city.body")}</p>
      <section aria-labelledby="city-meanwhile" className="mt-8">
        <h2 id="city-meanwhile" className="font-serif text-xl text-content">
          {t("city.meanwhileTitle")}
        </h2>
        <p className="mt-2 text-content-dim">{t("city.meanwhile")}</p>
        <p className="mt-4">
          <Link
            href={
              home?.fipsCode ? countyHref(home.fipsCode) : "/region/counties"
            }
            prefetch={false}
            className="underline underline-offset-2"
          >
            {home?.fipsCode
              ? t("city.toCounty", { county: label(home.name) })
              : t("city.toCounties")}
          </Link>
        </p>
      </section>
    </>
  );
}
