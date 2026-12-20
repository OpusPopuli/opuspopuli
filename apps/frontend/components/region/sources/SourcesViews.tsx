"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import { useFreshQuery } from "@/lib/use-fresh-query";
import { isCountyFips } from "@/lib/shapes";
import { countyHref } from "@/lib/region/counties";
import {
  GET_COUNTY_DATA_SOURCES,
  GET_DATA_SOURCES_INDEX,
  type CountyDataSourcesData,
  type DataSourcesIndexData,
  type RegionDataSources,
} from "@/lib/graphql/data-sources";
import { ViewHeading } from "@/components/ui/ViewHeading";
import { LoadingSkeleton } from "@/components/region/ListStates";
import { useCountyLabel } from "@/components/region/statewide/useCountyLabel";
import { DataSourceList } from "./DataSources";

/** "Read successfully" is a read, not a guarantee (#1600 wording rules). */
function ReadNote() {
  const { t } = useTranslation("region");
  return (
    <p className="mt-2 max-w-prose text-sm text-content-dim">
      {t("dataSources.readNote")}
    </p>
  );
}

function Failed() {
  const { t } = useTranslation("region");
  return (
    <p role="status" className="mt-6 text-content-dim">
      {t("dataSources.failed")}
    </p>
  );
}

/**
 * One county's sources (#1600): `/region/county/06055/sources`. A county
 * this node doesn't cover says so, rather than listing nothing.
 */
export function CountySourcesView({ fips }: Readonly<{ fips: string }>) {
  const { t } = useTranslation("region");
  const label = useCountyLabel();
  const valid = isCountyFips(fips);
  const read = useFreshQuery<CountyDataSourcesData>(GET_COUNTY_DATA_SOURCES, {
    variables: { fips },
    skip: !valid,
  });
  const region = read.data?.countyDataSources ?? null;

  if (valid && read.loading) {
    return <LoadingSkeleton count={4} height="h-16" />;
  }
  if (read.error && !region) return <Failed />;
  if (!region) {
    return (
      <div>
        <ViewHeading className="font-serif text-3xl text-content">
          {t("dataSources.indexTitle")}
        </ViewHeading>
        <p className="mt-3 text-content-dim">{t("dataSources.notCovered")}</p>
        <p className="mt-4">
          <Link href="/region/sources" className="underline underline-offset-2">
            {t("dataSources.everyCounty")}
          </Link>
        </p>
      </div>
    );
  }
  const county = label(region.regionName);
  return (
    <article>
      <p className="text-sm">
        <Link
          href={countyHref(fips)}
          prefetch={false}
          className="underline underline-offset-2"
        >
          {t("dataSources.backToCounty", { county })}
        </Link>
      </p>
      <ViewHeading className="mt-2 font-serif text-3xl text-content">
        {t("dataSources.countyTitle", { county })}
      </ViewHeading>
      <p className="mt-3 max-w-prose text-content-dim">
        {t("dataSources.countyIntro", { county })}
      </p>
      <ReadNote />
      <div className="mt-6">
        <DataSourceList sources={region.sources} />
      </div>
      <p className="mt-6 text-sm">
        <Link href="/region/sources" className="underline underline-offset-2">
          {t("dataSources.everyCounty")}
        </Link>
      </p>
    </article>
  );
}

function RegionBlock({
  region,
  heading,
}: Readonly<{ region: RegionDataSources; heading: React.ReactNode }>) {
  const headingId = `sources-${region.regionId}`;
  return (
    <section aria-labelledby={headingId} className="mt-8">
      <h3 id={headingId} className="font-serif text-xl text-content">
        {heading}
      </h3>
      <DataSourceList sources={region.sources} />
    </section>
  );
}

/**
 * Every source, statewide and for each county this node covers (#1600):
 * `/region/sources`. Linked from each county's page, How it works and
 * /transparency.
 */
export function DataSourcesIndexView() {
  const { t } = useTranslation("region");
  const label = useCountyLabel();
  const read = useFreshQuery<DataSourcesIndexData>(GET_DATA_SOURCES_INDEX);
  const regions = read.data?.dataSourcesIndex ?? null;

  if (read.loading) return <LoadingSkeleton count={6} height="h-16" />;
  if (!regions) return <Failed />;
  const counties = regions.filter((r) => r.fips && isCountyFips(r.fips));
  const states = regions.filter((r) => !counties.includes(r));
  return (
    <article>
      <ViewHeading className="font-serif text-3xl text-content">
        {t("dataSources.indexTitle")}
      </ViewHeading>
      <p className="mt-3 max-w-prose text-content-dim">
        {t("dataSources.indexIntro")}
      </p>
      <ReadNote />
      {states.length > 0 && (
        <section aria-labelledby="sources-statewide" className="mt-8">
          <h2
            id="sources-statewide"
            className="font-serif text-2xl text-content"
          >
            {t("dataSources.statewide")}
          </h2>
          {states.map((region) => (
            <RegionBlock
              key={region.regionId}
              region={region}
              heading={region.regionName}
            />
          ))}
        </section>
      )}
      {counties.length > 0 && (
        <section aria-labelledby="sources-counties" className="mt-12">
          <h2
            id="sources-counties"
            className="font-serif text-2xl text-content"
          >
            {t("dataSources.counties")}
          </h2>
          {counties.map((region) => (
            <RegionBlock
              key={region.regionId}
              region={region}
              heading={
                <Link
                  href={countyHref(region.fips!)}
                  prefetch={false}
                  className="underline-offset-2 hover:underline"
                >
                  {label(region.regionName)}
                </Link>
              }
            />
          ))}
        </section>
      )}
    </article>
  );
}
