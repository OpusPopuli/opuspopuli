"use client";

import Link from "next/link";
import { Trans, useTranslation } from "react-i18next";
import { useGovernmentNames } from "@/lib/region/government-names";
import type {
  CountyBoardMember,
  CountyMeeting,
  NextElection,
} from "@/lib/graphql/counties";
import { SourceLink } from "@/components/map/ShapeSources";
import { SourceLine } from "@/components/region/sources/DataSources";
import type { DataSource } from "@/lib/graphql/data-sources";
import type { Representative } from "@/lib/graphql/region";
import { useDates } from "@/lib/use-dates";
import { SavedCopyNote } from "@/components/region/SavedCopyNote";

/** A section's frame: a heading and its body. Rendered only with content. */
function Section({
  id,
  title,
  children,
  className,
  saved = false,
}: Readonly<{
  id: string;
  title: string;
  children: React.ReactNode;
  className?: string;
  /** Its figures are the device's saved copy: the check failed (#1551). */
  saved?: boolean;
}>) {
  return (
    <section aria-labelledby={id} className={className}>
      <h2 id={id} className="font-serif text-xl text-content">
        {title}
      </h2>
      {saved && <SavedCopyNote className="mt-1" />}
      <div className="mt-3">{children}</div>
    </section>
  );
}

/**
 * The law behind the signature figure, when the region names one, and what
 * qualifying means (#1113): it puts a question to the voters, who decide it.
 */
export function LawNote({
  law,
}: Readonly<{ law: { citation: string; url: string } | null }>) {
  const { t } = useTranslation("map");
  // Only a link the reader can safely follow: the regions schema requires
  // HTTPS, and this is the last place to refuse anything else.
  const cited = law?.url.startsWith("https://") ? law : null;
  return (
    <div className="mt-3 space-y-1 text-sm text-content-dim">
      {cited && (
        <p>
          <Trans
            t={t}
            i18nKey="countyView.law.citation"
            values={{ citation: cited.citation }}
            components={[
              <a
                key="law"
                href={cited.url}
                rel="noopener noreferrer"
                target="_blank"
                className="underline underline-offset-2"
              />,
            ]}
          />
        </p>
      )}
      <p>{t("countyView.law.notPassing")}</p>
    </div>
  );
}

const PLAIN_EMAIL = /^[^\s@?&#]+@[^\s@?&#]+\.[a-z]{2,}$/i;

/** What a row needs of a member: a board roster row or a representative. */
type BoardContact = Pick<
  CountyBoardMember,
  "id" | "name" | "district" | "contactInfo"
>;

/** A board member and how to reach them. */
function MemberRow({ member }: Readonly<{ member: BoardContact }>) {
  const { t } = useTranslation("map");
  const phone = member.contactInfo?.offices?.find((o) => o.phone)?.phone;
  // A plain address only: no query (`?bcc=…`) rides along into the
  // reader's mail client.
  const rawEmail = member.contactInfo?.email ?? "";
  const email = PLAIN_EMAIL.test(rawEmail) ? rawEmail : null;
  return (
    <li className="py-2">
      <Link
        href={`/region/representatives/${encodeURIComponent(member.id)}`}
        prefetch={false}
        className="font-semibold text-content underline-offset-2 hover:underline"
      >
        {member.name}
      </Link>
      <span className="text-content-dim">
        {" · "}
        {t("countyView.board.district", { district: member.district })}
      </span>
      {(email || phone) && (
        <div className="mt-0.5 flex flex-wrap gap-x-4 text-sm">
          {email && (
            <a
              href={`mailto:${email}`}
              className="underline underline-offset-2"
            >
              {email}
            </a>
          )}
          {phone && (
            <a
              href={`tel:${phone.replaceAll(/[^\d+]/g, "")}`}
              className="underline underline-offset-2"
            >
              {phone}
            </a>
          )}
        </div>
      )}
    </li>
  );
}

function MemberList({
  members,
}: Readonly<{ members: readonly BoardContact[] }>) {
  return (
    <ul className="divide-y divide-line">
      {members.map((member) => (
        <MemberRow key={member.id} member={member} />
      ))}
    </ul>
  );
}

/** The county's board, every member with their contact. */
export function BoardSection({
  members,
  seatCount,
  saved = false,
  sources = [],
}: Readonly<{
  members: readonly CountyBoardMember[];
  seatCount: number;
  saved?: boolean;
  /** Where the board comes from (#1600). */
  sources?: readonly DataSource[];
}>) {
  const { t } = useTranslation("map");
  return (
    <Section
      id="county-board"
      title={t("countyView.board.title", { count: seatCount })}
      saved={saved}
    >
      <MemberList members={members} />
      <SourceLine sources={sources} />
    </Section>
  );
}

export function MeetingLine({ meeting }: Readonly<{ meeting: CountyMeeting }>) {
  const { formatDate } = useDates();
  const { t } = useTranslation("map");
  return (
    <p>
      <span className="font-semibold text-content">
        {formatDate(meeting.scheduledAt)}
      </span>
      {" · "}
      {meeting.title}
      {meeting.agendaUrl?.startsWith("https://") && (
        <>
          {" · "}
          <a
            href={meeting.agendaUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-2"
          >
            {t("countyView.act.agenda")}
          </a>
        </>
      )}
    </p>
  );
}

/**
 * Your county, first (R3, §2.9): who to contact, the next election, your
 * state legislators. Each part only when sourced. The next meeting is in
 * "How far your voice carries", beside the figures (#1553).
 */
export function ActBand({
  election,
  electionFailed = false,
  ownSeat,
  board,
  boardSaved = false,
  legislators,
  boardSources = [],
}: Readonly<{
  /** The next election on the calendar, with its stated deadlines. */
  election: NextElection | null;
  /** The calendar couldn't be read: said, rather than shown as none. */
  electionFailed?: boolean;
  /** Your own supervisor, when your district resolved to one seat. */
  ownSeat: Representative | null;
  /** The whole board, when no single seat is yours. */
  board: readonly CountyBoardMember[] | null;
  /** The seat or board shown is the device's saved copy (#1551). */
  boardSaved?: boolean;
  legislators: readonly Representative[];
  /** Where the board comes from (#1600). */
  boardSources?: readonly DataSource[];
}>) {
  const { t } = useTranslation("map");
  const { boardMember } = useGovernmentNames();
  return (
    <Section
      id="county-act"
      title={t("countyView.act.title")}
      className="rounded-lg border-l-[3px] border-accent bg-surface-sunk p-5"
    >
      <div className="space-y-5">
        {ownSeat && (
          <div>
            <h3 className="text-sm font-semibold text-content-dim">
              {t("countyView.act.yourSupervisor", { boardMember })}
            </h3>
            {boardSaved && <SavedCopyNote />}
            <MemberList members={[ownSeat]} />
            <SourceLine sources={boardSources} />
          </div>
        )}
        {!ownSeat && board && board.length > 0 && (
          <div>
            <h3 className="text-sm font-semibold text-content-dim">
              {t("countyView.act.yourBoard")}
            </h3>
            {boardSaved && <SavedCopyNote />}
            <MemberList members={board} />
            <SourceLine sources={boardSources} />
          </div>
        )}
        {election && <ElectionBlock election={election} />}
        {!election && electionFailed && (
          <div>
            <h3 className="text-sm font-semibold text-content-dim">
              {t("countyView.act.nextElection")}
            </h3>
            <p role="status" className="text-sm text-content-dim">
              {t("countyView.act.electionFailed")}
            </p>
          </div>
        )}
        {legislators.length > 0 && (
          <div>
            <h3 className="text-sm font-semibold text-content-dim">
              {t("countyView.act.legislators")}
            </h3>
            <ul className="mt-1 space-y-1">
              {legislators.map((rep) => (
                <li key={rep.id}>
                  <Link
                    href={`/region/representatives/${encodeURIComponent(rep.id)}`}
                    prefetch={false}
                    className="font-semibold text-content underline-offset-2 hover:underline"
                  >
                    {rep.name}
                  </Link>
                  <span className="text-content-dim">
                    {" · "}
                    {t("countyView.act.seat", {
                      chamber: rep.chamber,
                      district: rep.district,
                    })}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Section>
  );
}

/**
 * The next election (#1490, plan §5.3): its name and day, the deadlines its
 * calendar states (none is ever computed), the county's measures on that
 * ballot, and where the dates come from. "No county measures" is said only
 * when the county's measures are in the record; otherwise nothing is.
 */
function ElectionBlock({ election }: Readonly<{ election: NextElection }>) {
  const { formatDate, retrievedOn } = useDates();
  const { t } = useTranslation("map");
  return (
    <div>
      <h3 className="text-sm font-semibold text-content-dim">
        {t("countyView.act.nextElection")}
      </h3>
      <p>
        <span className="font-semibold text-content">
          {formatDate(election.date)}
        </span>
        {" · "}
        {election.name}
        {election.countySpecial && (
          <span className="text-content-dim">
            {" · "}
            {t("countyView.act.countySpecial")}
          </span>
        )}
      </p>
      {(election.registrationDeadline || election.vbmRequestDeadline) && (
        <ul className="mt-1 space-y-0.5 text-sm text-content">
          {election.registrationDeadline && (
            <li>
              <Deadline
                day={election.registrationDeadline}
                upcoming="countyView.act.registerBy"
                passed="countyView.act.registerPassed"
              />
            </li>
          )}
          {election.vbmRequestDeadline && (
            <li>
              <Deadline
                day={election.vbmRequestDeadline}
                upcoming="countyView.act.mailBallotBy"
                passed="countyView.act.mailBallotPassed"
              />
            </li>
          )}
        </ul>
      )}
      <ElectionMeasures election={election} />
      <p className="mt-1 text-xs text-content-dim">
        <SourceLink
          source={{
            name: election.name,
            url: election.sourceUrl,
            retrievedAt: election.retrievedAt,
          }}
        >
          {t("countyView.act.electionSource")}
        </SourceLink>
        {", "}
        {t("preview.retrieved", { date: retrievedOn(election.retrievedAt) })}
      </p>
    </div>
  );
}

/** Today on the reader's calendar, YYYY-MM-DD. */
function today(): string {
  return new Date().toLocaleDateString("en-CA");
}

/**
 * A deadline as the calendar states it: an instruction while it's ahead,
 * a past fact once it's gone. The date is the source's, never computed
 * (§5.3); only whether it's passed is decided here. A passed registration
 * deadline isn't "registration closed": some states register voters up to
 * and on election day, so the line says only that the date has passed.
 */
function Deadline({
  day,
  upcoming,
  passed,
}: Readonly<{ day: string; upcoming: string; passed: string }>) {
  const { formatDate } = useDates();
  const { t } = useTranslation("map");
  return <>{t(day < today() ? passed : upcoming, { date: formatDate(day) })}</>;
}

/** The county's measures on the next ballot, where they're in the record. */
function ElectionMeasures({ election }: Readonly<{ election: NextElection }>) {
  const { t } = useTranslation("map");
  if (!election.measuresLoaded) return null;
  if (election.measures.length === 0) {
    return (
      <p className="mt-1 text-sm text-content-dim">
        {t("countyView.act.noMeasures")}
      </p>
    );
  }
  return (
    <div className="mt-2">
      <p className="text-sm text-content-dim">
        {t("countyView.act.measures", { count: election.measures.length })}
      </p>
      <MeasureLinks measures={election.measures} />
    </div>
  );
}

/** Measures, each linked to its page, where its source is cited. */
export function MeasureLinks({
  measures,
}: Readonly<{ measures: readonly { id: string; title: string }[] }>) {
  return (
    <ul className="mt-1 space-y-1">
      {measures.map((measure) => (
        <li key={measure.id}>
          <Link
            href={`/region/propositions/${encodeURIComponent(measure.id)}`}
            prefetch={false}
            className="font-semibold text-content underline-offset-2 hover:underline"
          >
            {measure.title}
          </Link>
        </li>
      ))}
    </ul>
  );
}
