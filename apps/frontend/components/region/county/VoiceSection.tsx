"use client";

import { useTranslation } from "react-i18next";
import type { CountyMeeting } from "@/lib/graphql/counties";
import type { Voice } from "@/lib/region/county-voice";
import { SourceLink } from "@/components/map/ShapeSources";
import { SourceLine } from "@/components/region/sources/DataSources";
import type { DataSource } from "@/lib/graphql/data-sources";
import { SavedCopyNote } from "@/components/region/SavedCopyNote";
import { useDates } from "@/lib/use-dates";
import { useFigureFormat } from "./useFigureFormat";
import { MeetingLine } from "./CountySections";
import { PublicComment } from "./PublicComment";
import { useStateName } from "./DecisionParts";
import { useGovernmentNames } from "@/lib/region/government-names";

/** Residents a dot stands for. */
const PER_DOT = 10_000;

/**
 * How far your voice carries (#1553, plan R8): how many people share each
 * official the reader elects, from the board up, then the next chance to be
 * heard. "Where your effort counts" became this. Each part only when
 * sourced (§3); the section isn't rendered with neither.
 */
export function VoiceSection({
  voice,
  countyFips,
  meeting,
  meetingFailed = false,
  showComment,
  saved = false,
  meetingSources = [],
}: Readonly<{
  voice: Voice | null;
  countyFips: string;
  meeting: CountyMeeting | null;
  /** The next meeting couldn't be read: said, rather than shown as none. */
  meetingFailed?: boolean;
  /**
   * The agenda's own words on how to comment, for the reader's own county
   * only: another county's tools stay with the reader's own (Q10).
   */
  showComment: boolean;
  /** The population or seats are the device's saved copy (#1551). */
  saved?: boolean;
  /** Where the meeting comes from (#1600). */
  meetingSources?: readonly DataSource[];
}>) {
  const { t } = useTranslation("map");
  return (
    <section aria-labelledby="county-voice" className="space-y-6">
      <div>
        <h2 id="county-voice" className="font-serif text-xl text-content">
          {t("countyView.voice.title")}
        </h2>
        {saved && <SavedCopyNote className="mt-1" />}
      </div>
      {voice && <Shares voice={voice} countyFips={countyFips} />}
      {(meeting || meetingFailed) && (
        <NextMeeting
          meeting={meeting}
          failed={meetingFailed}
          showComment={showComment}
          sources={meetingSources}
        />
      )}
    </section>
  );
}

/** The officials, each with the people they answer to, as dots. */
function Shares({
  voice,
  countyFips,
}: Readonly<{ voice: Voice; countyFips: string }>) {
  const { t } = useTranslation("map");
  const format = useFigureFormat();
  const stateName = useStateName(countyFips);
  const names = useGovernmentNames();
  return (
    <div className="space-y-4">
      <p className="text-sm text-content-dim">
        {t("countyView.voice.lead", { residents: format(PER_DOT, "number") })}
      </p>
      <dl className="space-y-4" data-testid="voice-shares">
        <Share
          label={t("countyView.voice.each", { member: names.boardMember })}
          value={format(voice.perSeat, "number")}
          residents={voice.perSeat}
          ink
        />
        {voice.chambers.map(({ chamber, perDistrict }) => (
          <Share
            key={chamber.type}
            label={t("countyView.voice.each", {
              member: names.member(chamber.type),
            })}
            value={t("countyView.voice.about", {
              value: format(perDistrict, "number"),
            })}
            residents={perDistrict}
          />
        ))}
      </dl>
      {voice.times && (
        <p className="text-sm text-content">
          {t("countyView.voice.times", {
            member: names.member(voice.times.chamber),
            boardMember: names.boardMember,
            times: format(voice.times.times, "number"),
          })}
        </p>
      )}
      <Working voice={voice} stateName={stateName} />
    </div>
  );
}

function Share({
  label,
  value,
  residents,
  ink = false,
}: Readonly<{
  label: string;
  value: string;
  residents: number;
  ink?: boolean;
}>) {
  // Under half a dot's worth, none: one dot would overstate the share.
  const dots = Math.round(residents / PER_DOT);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 text-sm">
      <dt className="text-content">{label}</dt>
      <dd className="font-semibold tabular-nums text-content">{value}</dd>
      <dd
        aria-hidden="true"
        className="col-span-2 mt-1 flex flex-wrap gap-0.5"
        data-dots={dots}
        hidden={dots === 0}
      >
        {Array.from({ length: dots }, (_, i) => (
          <span
            key={i}
            className={`h-1.5 w-1.5 rounded-full ${ink ? "bg-content" : "bg-content-dim"}`}
          />
        ))}
      </dd>
    </div>
  );
}

/** How each share is worked out, and where each part comes from. */
function Working({
  voice,
  stateName,
}: Readonly<{ voice: Voice; stateName: string | null }>) {
  const { t } = useTranslation("map");
  const { retrievedOn } = useDates();
  const format = useFigureFormat();
  const names = useGovernmentNames();
  const { population, statePopulation } = voice;
  return (
    <div className="space-y-1 text-xs text-content-dim">
      <p>
        {t("countyView.voice.working", {
          boardMember: names.boardMember,
          population: format(population.value, "number"),
          count: voice.seatCount,
        })}
      </p>
      {statePopulation &&
        voice.chambers.map(({ chamber }) => (
          <p key={chamber.type}>
            {t(
              stateName
                ? "countyView.voice.workingState"
                : "countyView.voice.workingStateUnnamed",
              {
                member: names.member(chamber.type),
                state: stateName,
                population: format(
                  statePopulation.stateValue as number,
                  "number",
                ),
                districts: format(chamber.districts, "number"),
                chamber: names.chamber(chamber.type),
              },
            )}
          </p>
        ))}
      <p>
        <SourceLink
          source={{
            name:
              population.sourceName ?? t("countyView.voice.populationSource"),
            url: population.sourceUrl,
            retrievedAt: population.retrievedAt ?? "",
          }}
        >
          {population.sourceName ?? t("countyView.voice.populationSource")}
        </SourceLink>
        {population.vintage && <>{`, ${population.vintage}`}</>}
        {voice.chambers.map(({ chamber }) => (
          <span key={chamber.type}>
            {"; "}
            <SourceLink
              source={{
                name: chamber.sourceName,
                url: chamber.sourceUrl,
                retrievedAt: chamber.retrievedAt,
              }}
            >
              {chamber.sourceName}
            </SourceLink>
            {", "}
            {t("countyView.figures.retrieved", {
              date: retrievedOn(chamber.retrievedAt),
            })}
          </span>
        ))}
      </p>
    </div>
  );
}

/**
 * The next board meeting: when, what, and its agenda; in the reader's own
 * county, how to comment, in the agenda's own words (#1495).
 */
function NextMeeting({
  meeting,
  failed,
  showComment,
  sources,
}: Readonly<{
  meeting: CountyMeeting | null;
  failed: boolean;
  showComment: boolean;
  sources: readonly DataSource[];
}>) {
  const { t } = useTranslation("map");
  return (
    <div
      id="county-next-meeting"
      className="rounded-lg border-l-[3px] border-accent bg-surface-sunk p-4"
    >
      <h3 className="text-sm font-semibold text-content">
        {/* "Your" only in the reader's own county (Q10). */}
        {showComment
          ? t("countyView.voice.nextMeeting")
          : t("countyView.act.nextMeeting")}
      </h3>
      {meeting ? (
        <>
          <MeetingLine meeting={meeting} />
          {showComment && meeting.publicComment && (
            <PublicComment comment={meeting.publicComment} />
          )}
          <SourceLine sources={sources} />
        </>
      ) : (
        failed && (
          <p role="status" className="text-sm text-content-dim">
            {t("countyView.act.meetingFailed")}
          </p>
        )
      )}
    </div>
  );
}
