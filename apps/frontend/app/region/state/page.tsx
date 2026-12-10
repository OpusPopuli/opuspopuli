"use client";

import Link from "next/link";
import { useQuery } from "@apollo/client/react";
import { Trans, useTranslation } from "react-i18next";
import {
  GET_BILLS,
  GET_PROPOSITIONS,
  GET_REGION_INFO,
  type BillsData,
  type PropositionsData,
  type RegionInfoData,
} from "@/lib/graphql/region";
import {
  GET_STATEWIDE_INITIATIVE,
  type StatewideInitiativeData,
} from "@/lib/graphql/counties";
import { denominatorWords, percent } from "@/lib/region/initiative";
import { useGovernmentNames } from "@/lib/region/government-names";
import {
  ActivityRow,
  DetailRow,
  IndexRow,
  LayerPageShell,
  LayerSection,
  Ledger,
} from "@/components/region/LayerPageShell";
import { ErrorState, LoadingSkeleton } from "@/components/region/ListStates";
import { useJurisdictions } from "@/components/region/JurisdictionsContext";
import { findState } from "@/lib/region-stack";
import { useStateLegislators } from "@/lib/hooks/useStateLegislators";
import { useRegionShapesFileState } from "@/lib/shapes/use-shape-file";
import { Shapes } from "@/components/map/Shapes";
import { ShapeSources, distinctSources } from "@/components/map/ShapeSources";
import { LevelNav } from "@/components/region/LevelNav";
import { useDates } from "@/lib/use-dates";

const RECENT_LIMIT = 5;

/**
 * The state layer page (#1196).
 *
 * This is where the five cards from the old /region live now — demoted from
 * "the whole page" to one level's index, and carrying the counts they never
 * had. Nothing was removed and no route moved; the page above simply stopped
 * pretending California is the container the reader lives in.
 */
export default function StateLayerPage() {
  const { formatDate } = useDates();
  const { t, i18n } = useTranslation("region");

  const { jurisdictions, loading, error, source } = useJurisdictions();
  // A signed-in reader's districts failed to load: their legislators can't
  // be shown, and "find where you live" would be wrong about them.
  const districtsFailed = Boolean(error) && source !== "device";
  const { data: billData } = useQuery<BillsData>(GET_BILLS, {
    variables: { take: RECENT_LIMIT },
  });
  const { data: propData } = useQuery<PropositionsData>(GET_PROPOSITIONS, {
    variables: { take: RECENT_LIMIT },
  });

  const legislators = useStateLegislators(jurisdictions);
  // Up a level from any county, for anyone (#1478): the state is named by
  // the reader's own districts when they're known, otherwise by the region.
  const { data: regionData, loading: regionLoading } =
    useQuery<RegionInfoData>(GET_REGION_INFO);
  // The state's own initiative requirement, under its region's rule (#1559).
  const { data: statewideData, loading: statewideLoading } =
    useQuery<StatewideInitiativeData>(GET_STATEWIDE_INITIATIVE);
  const statewide = statewideData?.statewideInitiative ?? null;
  // The chambers as the region names them (#1557), e.g. "Assembly and
  // Senate"; just the legislature where it names none.
  const { namedChambers } = useGovernmentNames();
  const legislatureLine =
    namedChambers.length > 0
      ? t("layer.state.legislature", {
          chambers: new Intl.ListFormat(i18n.language, {
            type: "conjunction",
          }).format(namedChambers),
        })
      : t("layer.state.legislatureUnnamed");
  const shapeRead = useRegionShapesFileState("COUNTY", false);
  const shapes =
    shapeRead.value && shapeRead.value.shapes.length > 0
      ? shapeRead.value
      : null;

  const located = findState(jurisdictions);
  const stateName = located?.name ?? regionData?.regionInfo?.name;

  // The state's outline too, so it appears with the page rather than
  // pushing it down when it arrives (#1111).
  if (
    loading ||
    statewideLoading ||
    (!stateName && regionLoading) ||
    !shapeRead.settled
  ) {
    return (
      <div className="mx-auto max-w-6xl px-8 py-12">
        <LoadingSkeleton count={3} height="h-20" />
      </div>
    );
  }

  const bills = billData?.bills.items ?? [];
  const nf = new Intl.NumberFormat(i18n.language);

  // Chamber comes off the roster row rather than the district we asked for,
  // so a representative is never labelled with a chamber we assumed.
  const seats = legislators.map((rep) => ({
    id: rep.id,
    label: t("layer.state.seatValue", {
      chamber: rep.chamber,
      district: rep.district,
      name: rep.name,
    }),
  }));
  const billTotal = billData?.bills.total;
  const propTotal = propData?.propositions.total;

  return (
    <LayerPageShell
      level="STATE"
      levelLabel={t("stack.levels.state")}
      name={stateName ?? t("stack.levels.state")}
      nav={<LevelNav current="STATE" />}
      meta={legislatureLine}
      header={
        <div className="mt-8">
          {/* The state's shape (#1478): every county's outline, as the
              statewide map draws them. A picture, so aria-hidden. */}
          {shapes && (
            <figure className="mx-auto mb-8 w-full max-w-[320px]">
              <Shapes
                viewBox={shapes.viewBox}
                items={shapes.shapes.map((shape) => ({
                  id: shape.jurisdictionId,
                  d: shape.path,
                  tone: "land" as const,
                }))}
              />
              <figcaption className="mt-2 text-xs text-content-dim">
                <ShapeSources sources={distinctSources(shapes.shapes)} />
              </figcaption>
            </figure>
          )}
          {/* No rule, no figure (#1559): a region that declares none shows
              none rather than another state's. */}
          {statewide && (
            <div className="border-l-[3px] border-line bg-surface-sunk px-6 py-5">
              <p className="font-serif text-5xl leading-none tabular-nums text-content">
                {nf.format(statewide.statuteSignatures)}
              </p>
              <p className="mt-3 font-semibold text-content">
                {t("layer.state.thresholdLead")}
              </p>
              <p className="mt-0.5 text-sm text-content-dim">
                <Trans
                  t={t}
                  i18nKey="layer.state.threshold"
                  values={{
                    share: percent(statewide.statuteShare, i18n.language),
                    denominator: denominatorWords(t, statewide.denominator),
                    year: statewide.year,
                    amendment: nf.format(statewide.amendmentSignatures),
                    citation: statewide.citation,
                  }}
                  components={[
                    <a
                      key="law"
                      href={statewide.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline underline-offset-2"
                    />,
                  ]}
                />
              </p>
            </div>
          )}

          {/* The civics hub, restored to the top of the page.

              This card existed on the old five-card /region directory and was
              lost in f0c3a956 when "Where you live" replaced it. Rebuilding it
              as an index row at the foot of "Browse this level" buried it: the
              hub explains the vocabulary — measure types, the glossary, the
              lifecycle — that the rest of this page assumes you already have,
              so it belongs before the content that needs it, not after.

              It sits on the STATE layer because that is the only government
              whose process is scraped: @opuspopuli/regions carries three
              California civics sources, all state-level. County and federal
              carry the same destination behind a building tag.

              Copy is the original's, now translated — the card shipped with
              hardcoded English, which is why no locale key existed for it. */}
          <Link
            href="/region/how-it-works"
            className="mt-4 flex items-center justify-between rounded-lg border border-info-line bg-info-surface px-6 py-4 transition-colors hover:bg-info-line"
          >
            <div>
              <h2 className="text-base font-semibold text-info">
                {t("layer.howItWorksLead")}
              </h2>
              <p className="mt-0.5 text-sm text-info">
                {t("layer.howItWorksBody")}
              </p>
            </div>
            <span aria-hidden="true" className="text-2xl">
              🏛️
            </span>
          </Link>
        </div>
      }
    >
      {seats.length > 0 && (
        <LayerSection title={t("layer.state.yourSeats")}>
          {seats.map((seat) => (
            <DetailRow
              key={seat.id}
              strong
              label={
                <Link
                  href={`/region/representatives/${seat.id}`}
                  prefetch={false}
                  className="underline decoration-line underline-offset-4 hover:decoration-accent"
                >
                  {seat.label}
                </Link>
              }
              detail={t("layer.county.resolvedFromPlain")}
            />
          ))}
        </LayerSection>
      )}

      {districtsFailed && (
        <div className="mb-8">
          <ErrorState entity={t("layer.state.yourSeats")} />
        </div>
      )}
      {!located && !districtsFailed && (
        <p className="mb-8 text-sm text-content-dim">
          <Link
            href="/region"
            prefetch={false}
            className="underline underline-offset-2"
          >
            {t("layer.state.findYours")}
          </Link>
        </p>
      )}

      <Ledger when={t("layer.when")} what={t("layer.state.whatDid")}>
        {bills.length === 0 ? (
          <p className="py-5 text-sm text-content-dim">
            {t("layer.state.noBills")}
          </p>
        ) : (
          bills.map((b) => (
            <ActivityRow
              key={b.id}
              badge={b.billNumber}
              what={b.title}
              sub={b.lastAction}
              when={b.lastActionDate ? formatDate(b.lastActionDate) : null}
              href={`/region/bills/${b.id}`}
            />
          ))
        )}
      </Ledger>

      {/* The five destinations from the old /region — every one still
          reachable, now with a number on the door. */}
      <LayerSection title={t("layer.browse")}>
        <IndexRow
          label={t("layer.state.bills")}
          href="/region/bills"
          count={billTotal === undefined ? null : nf.format(billTotal)}
        />
        <IndexRow
          label={t("layer.state.propositions")}
          href="/region/propositions"
          count={propTotal === undefined ? null : nf.format(propTotal)}
        />
        <IndexRow
          label={t("layer.state.committees")}
          href="/region/legislative-committees"
          count={t("layer.seeAll")}
        />
        <IndexRow
          label={t("layer.state.finance")}
          href="/region/campaign-finance"
          count={t("layer.seeAll")}
        />
        <IndexRow
          label={t("layer.state.representatives")}
          href="/region/representatives"
          count={t("layer.seeAll")}
        />
      </LayerSection>
    </LayerPageShell>
  );
}
