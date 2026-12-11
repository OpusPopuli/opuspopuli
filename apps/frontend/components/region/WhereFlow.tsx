"use client";

import Link from "next/link";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useGovernmentNames } from "@/lib/region/government-names";
import {
  GET_COUNTY_THRESHOLDS,
  type CountyThresholdsData,
} from "@/lib/graphql/counties";
import { countyHref } from "@/lib/region/counties";
import { cn } from "@/lib/ui/cn";
import { Button, buttonVariants } from "@/components/ui/Button";
import { ViewHeading } from "@/components/ui/ViewHeading";
import { useJurisdictions } from "@/components/region/JurisdictionsContext";
import { LocateForm } from "@/components/region/LocateForm";
import { ADDRESSES_HREF } from "@/components/region/NoLocationState";
import { ErrorState, LoadingSkeleton } from "@/components/region/ListStates";
import { CountyDirectory } from "@/components/region/statewide/CountyDirectory";
import { useCountyLabel } from "@/components/region/statewide/useCountyLabel";
import { useHomeCounty } from "@/components/region/useHomeCounty";
import { useFreshQuery } from "@/lib/use-fresh-query";

type Step = "county" | "districts" | "done";
const STEPS: readonly Step[] = ["county", "districts", "done"];

/**
 * "Where do you live?" (#1479, plan decision 4), in three steps:
 *
 * 1. Your county, from a searchable list of every county: its public code
 *    is all that's kept, on this device (Q6).
 * 2. Optionally, your location or an address, through `LocateForm`
 *    unchanged from #1456: used once, then dropped.
 * 3. Your districts, and the way to your county.
 *
 * Each step's heading takes focus as it appears, so a screen reader starts
 * reading the new step. A signed-in reader's location is their account's
 * address, so they're sent to settings instead.
 */
export function WhereFlow() {
  const { t } = useTranslation("map");
  const { source } = useJurisdictions();
  const [step, setStep] = useState<Step>("county");

  if (source === null) return <LoadingSkeleton count={3} height="h-20" />;
  if (source === "account") return <SignedIn />;

  return (
    <div key={step}>
      <p id={STEP_ID} className="text-sm text-content-dim">
        {t("where.step", { n: STEPS.indexOf(step) + 1, total: STEPS.length })}
      </p>
      {step === "county" && <CountyStep next={() => setStep("districts")} />}
      {step === "districts" && (
        <DistrictsStep
          back={() => setStep("county")}
          next={() => setStep("done")}
        />
      )}
      {step === "done" && <DoneStep />}
    </div>
  );
}

const HEADING = "font-serif text-3xl text-content";
/** "Step n of 3", read with each step's heading as it takes focus. */
const STEP_ID = "where-step";

function CountyStep({ next }: Readonly<{ next: () => void }>) {
  const { t } = useTranslation("map");
  const { setCounty } = useJurisdictions();
  const counties = useFreshQuery<CountyThresholdsData>(GET_COUNTY_THRESHOLDS);

  return (
    <>
      <ViewHeading className={HEADING} describedBy={STEP_ID}>
        {t("where.title")}
      </ViewHeading>
      <p className="mt-2 text-content-dim">{t("where.county.body")}</p>
      <div className="mt-6">
        {counties.loading && <LoadingSkeleton count={3} height="h-10" />}
        {counties.error && !counties.data && (
          <>
            <ErrorState entity={t("directory.entity")} />
            {/* The lookup doesn't need the list: an address finds the
                county too. */}
            <Button variant="secondary" className="mt-4" onClick={next}>
              {t("where.county.byAddress")}
            </Button>
          </>
        )}
        {counties.data && (
          <CountyDirectory
            counties={counties.data.countyThresholds}
            onChoose={(fips) => {
              setCounty(fips);
              next();
            }}
          />
        )}
      </div>
    </>
  );
}

function DistrictsStep({
  back,
  next,
}: Readonly<{ back: () => void; next: () => void }>) {
  const { t } = useTranslation("map");
  const { boardMember } = useGovernmentNames();
  const label = useCountyLabel();
  const home = useHomeCounty();

  return (
    <>
      <ViewHeading className={HEADING} describedBy={STEP_ID}>
        {t("where.districts.title")}
      </ViewHeading>
      <p className="mt-2 text-content-dim">
        {home
          ? t("where.districts.body", {
              county: label(home.name),
              boardMember,
            })
          : t("where.districts.bodyNoCounty")}
      </p>
      <div className="mt-6">
        <LocateForm onLocated={next} />
      </div>
      <div className="mt-6 flex flex-wrap gap-3">
        <Button variant="secondary" onClick={next}>
          {t("where.districts.skip")}
        </Button>
        <Button variant="ghost" onClick={back}>
          {t("where.back")}
        </Button>
      </div>
    </>
  );
}

function DoneStep() {
  const { t } = useTranslation("map");
  const { boardMember } = useGovernmentNames();
  const label = useCountyLabel();
  const { jurisdictions } = useJurisdictions();
  const home = useHomeCounty();
  const county = home ? label(home.name) : null;

  return (
    <>
      <ViewHeading className={HEADING} describedBy={STEP_ID}>
        {t("where.done.title")}
      </ViewHeading>
      {jurisdictions.length > 0 ? (
        <ul className="mt-4 list-disc space-y-1 pl-6 text-content">
          {jurisdictions.map(({ jurisdiction }) => (
            <li key={jurisdiction.id}>{jurisdiction.name}</li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-content-dim">
          {county
            ? t("where.done.countyOnly", { county, boardMember })
            : t("where.done.nothing")}
        </p>
      )}
      <p className="mt-4 text-sm text-content-dim">{t("where.done.kept")}</p>
      <Link
        href={home ? countyHref(home.fips) : "/region/counties"}
        prefetch={false}
        className={cn(buttonVariants({ variant: "gold" }), "mt-6")}
      >
        {county
          ? t("where.done.toCounty", { county })
          : t("where.done.toCounties")}
      </Link>
    </>
  );
}

function SignedIn() {
  const { t } = useTranslation("map");
  return (
    <>
      <ViewHeading className={HEADING}>{t("where.title")}</ViewHeading>
      <p className="mt-2 text-content-dim">{t("where.signedIn.body")}</p>
      <Link
        href={ADDRESSES_HREF}
        prefetch={false}
        className={cn(buttonVariants({ variant: "secondary" }), "mt-6")}
      >
        {t("where.signedIn.link")}
      </Link>
    </>
  );
}
