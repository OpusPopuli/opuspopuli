"use client";

import { useTranslation } from "react-i18next";
import { useGovernmentNames } from "@/lib/region/government-names";
import type { CountyStatistic } from "@/lib/graphql/counties";
import {
  landStakeOf,
  marginWorthShowing,
  type HouseholdSplit,
  type LandStake,
} from "@/lib/region/county-decisions";
import { useFigureFormat } from "./useFigureFormat";
import {
  DecisionRow,
  Hundred,
  Move,
  Sources,
  SupervisorLink,
  VisitorMove,
  useStateName,
  type DecisionReader,
} from "./DecisionParts";

/**
 * What gets built, and where (#1553): who rents and is stretched by it,
 * drawn as a hundred households; who lives where the board is the only
 * local government; and what rent costs. Shown with any of them (§3).
 */
export function LandDecision({
  statistics,
  countyFips,
  reader,
}: Readonly<{
  statistics: readonly CountyStatistic[];
  countyFips: string;
  reader: DecisionReader;
}>) {
  const { t } = useTranslation("map");
  const stake = landStakeOf(statistics);
  if (!stake) return null;
  return (
    <DecisionRow
      id="decision-land"
      eyebrow={t("countyView.decisions.land.eyebrow")}
      title={t("countyView.decisions.land.title")}
      lead={<p>{t("countyView.decisions.land.lead")}</p>}
      stake={
        <>
          {stake.households && <Households split={stake.households} />}
          {stake.outside && <Outside outside={stake.outside} />}
          {stake.rent && <Rent rent={stake.rent} countyFips={countyFips} />}
          <Sources figures={stake.sources} />
        </>
      }
      move={<LandMove reader={reader} />}
    />
  );
}

/** Every 100 households: stretched renters, other renters, owners. */
function Households({ split }: Readonly<{ split: HouseholdSplit }>) {
  const { t } = useTranslation("map");
  const format = useFigureFormat();
  return (
    <>
      <p className="text-content">
        <span className="mr-2 text-4xl font-bold tabular-nums tracking-tight">
          {split.burdened}
        </span>
        <span className="text-lg font-semibold">
          {t("countyView.decisions.land.burdened")}
        </span>
      </p>
      <Hundred
        testId="households"
        parts={[
          {
            key: "stretched",
            label: t("countyView.decisions.land.stretched"),
            count: split.burdened,
            figure: t("countyView.decisions.ofHundred", {
              count: split.burdened,
            }),
            tone: "bg-content",
          },
          {
            key: "otherRenters",
            label: t("countyView.decisions.land.otherRenters"),
            count: split.otherRenters,
            figure: t("countyView.decisions.ofHundred", {
              count: split.otherRenters,
            }),
            tone: "bg-content-dim",
          },
          {
            key: "owners",
            label: t("countyView.decisions.land.owners"),
            count: split.owners,
            figure: t("countyView.decisions.ofHundred", {
              count: split.owners,
            }),
            tone: "border border-content-dim bg-transparent",
          },
        ]}
      />
      <p className="text-xs text-content-dim">
        {t("countyView.decisions.land.working", {
          renters: format(split.renterShare.value, "percent"),
          burdened: format(split.rentBurden.value, "percent"),
        })}
      </p>
    </>
  );
}

function Outside({
  outside,
}: Readonly<{ outside: NonNullable<LandStake["outside"]> }>) {
  const { t } = useTranslation("map");
  const format = useFigureFormat();
  const share = format(outside.share.value, "percent");
  return (
    <p className="text-sm text-content">
      {outside.people
        ? t("countyView.decisions.land.outside", {
            people: format(outside.people.value, "number"),
            share,
          })
        : t("countyView.decisions.land.outsideShare", { share })}
    </p>
  );
}

function Rent({
  rent,
  countyFips,
}: Readonly<{ rent: CountyStatistic; countyFips: string }>) {
  const { t } = useTranslation("map");
  const format = useFigureFormat();
  const stateName = useStateName(countyFips);
  return (
    <p className="text-sm text-content">
      <span className="font-semibold tabular-nums">
        {format(rent.value, "usd")}
      </span>
      {marginWorthShowing(rent) && (
        <span className="text-content-dim">
          {" "}
          {t("countyView.figures.margin", {
            margin: format(rent.marginOfError as number, "usd"),
          })}
        </span>
      )}{" "}
      {t("countyView.decisions.land.rent")}
      {rent.stateValue !== null && stateName && (
        <span className="text-content-dim">
          {". "}
          {t("countyView.figures.state", {
            state: stateName,
            value: format(rent.stateValue, "usd"),
          })}
        </span>
      )}
    </p>
  );
}

/**
 * The land-use move: write to your supervisor, or the board when its
 * contacts are on the page; with neither, no move (R4).
 */
function LandMove({ reader }: Readonly<{ reader: DecisionReader }>) {
  const { t } = useTranslation("map");
  const { boardMember } = useGovernmentNames();
  if (!reader.isHome) return <VisitorMove reader={reader} />;
  if (!reader.ownSeat && !reader.boardContacts) return null;
  return (
    <Move
      title={t("countyView.decisions.land.move.title", { boardMember })}
      body={t("countyView.decisions.land.move.body")}
      effort={t("countyView.decisions.land.move.effort")}
    >
      <SupervisorLink reader={reader} />
    </Move>
  );
}
