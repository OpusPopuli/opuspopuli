"use client";

import Link from "next/link";
import { useMemo } from "react";
import { Trans, useTranslation } from "react-i18next";
import type {
  CountyBoardMember,
  CountyMeeting,
  CountyThreshold,
} from "@/lib/graphql/counties";
import type { Representative } from "@/lib/graphql/region";
import { residentsPerSeat } from "@/lib/region/county-sections";
import { formatDate } from "@/lib/format";
import { SourcedFigure } from "@/components/region/SourcedFigure";

/** A section's frame: a heading and its body. Rendered only with content. */
function Section({
  id,
  title,
  children,
  className,
}: Readonly<{
  id: string;
  title: string;
  children: React.ReactNode;
  className?: string;
}>) {
  return (
    <section aria-labelledby={id} className={className}>
      <h2 id={id} className="font-serif text-xl text-content">
        {title}
      </h2>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function useNumber() {
  const { i18n } = useTranslation("map");
  return useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language]);
}

/**
 * Where your effort counts (§2.7): residents per board seat, and the
 * signatures a county initiative needs, each from its own record.
 */
export function LeverageSection({
  county,
  seatCount,
}: Readonly<{ county: CountyThreshold; seatCount: number }>) {
  const { t } = useTranslation("map");
  const nf = useNumber();
  const perSeat = residentsPerSeat(
    county.population,
    Boolean(county.populationSource),
    seatCount,
  );
  return (
    <Section id="county-leverage" title={t("countyView.leverage.title")}>
      <dl className="space-y-3 text-sm">
        {perSeat !== null && county.populationSource && (
          <SourcedFigure
            label={t("countyView.leverage.perSeat", { count: seatCount })}
            value={nf.format(perSeat)}
            source={{
              url: county.populationSource,
              date: county.populationAsOf ?? null,
              dateKind: "asOf",
            }}
          />
        )}
        <SourcedFigure
          label={t("preview.signatures")}
          value={nf.format(county.signaturesRequired)}
          source={{
            url: county.sourceUrl,
            date: county.retrievedAt,
            dateKind: "retrieved",
          }}
        />
      </dl>
      <LawNote law={county.legalBasis ?? null} />
    </Section>
  );
}

/**
 * The law behind the signature figure, when the region names one, and what
 * qualifying means (#1113): it puts a question to the voters, who decide it.
 */
function LawNote({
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
            i18nKey="countyView.leverage.law"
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
      <p>{t("countyView.leverage.notPassing")}</p>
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
}: Readonly<{ members: readonly CountyBoardMember[]; seatCount: number }>) {
  const { t } = useTranslation("map");
  return (
    <Section
      id="county-board"
      title={t("countyView.board.title", { count: seatCount })}
    >
      <MemberList members={members} />
    </Section>
  );
}

function MeetingLine({ meeting }: Readonly<{ meeting: CountyMeeting }>) {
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
 * Your county, first (R3, §2.9): your next chance to be heard, who to
 * contact, your state legislators. Each part only when sourced.
 */
export function ActBand({
  meeting,
  ownSeat,
  board,
  legislators,
}: Readonly<{
  meeting: CountyMeeting | null;
  /** Your own supervisor, when your district resolved to one seat. */
  ownSeat: Representative | null;
  /** The whole board, when no single seat is yours. */
  board: readonly CountyBoardMember[] | null;
  legislators: readonly Representative[];
}>) {
  const { t } = useTranslation("map");
  return (
    <Section
      id="county-act"
      title={t("countyView.act.title")}
      className="rounded-lg border-l-[3px] border-accent bg-surface-sunk p-5"
    >
      <div className="space-y-5">
        {meeting && (
          <div>
            <h3 className="text-sm font-semibold text-content-dim">
              {t("countyView.act.nextMeeting")}
            </h3>
            <MeetingLine meeting={meeting} />
          </div>
        )}
        {ownSeat && (
          <div>
            <h3 className="text-sm font-semibold text-content-dim">
              {t("countyView.act.yourSupervisor")}
            </h3>
            <MemberList members={[ownSeat]} />
          </div>
        )}
        {!ownSeat && board && board.length > 0 && (
          <div>
            <h3 className="text-sm font-semibold text-content-dim">
              {t("countyView.act.yourBoard")}
            </h3>
            <MemberList members={board} />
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

/** Another county: the next meeting in one line (Q10). */
export function ActLine({ meeting }: Readonly<{ meeting: CountyMeeting }>) {
  const { t } = useTranslation("map");
  return (
    <p className="text-sm text-content-dim">
      {t("countyView.act.nextMeetingLine", {
        when: formatDate(meeting.scheduledAt),
      })}
    </p>
  );
}
