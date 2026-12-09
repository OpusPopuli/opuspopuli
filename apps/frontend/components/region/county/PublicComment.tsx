"use client";

import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MeetingPublicComment } from "@/lib/graphql/counties";
import { agendaParagraphs, agendaParts } from "@/lib/region/agenda-links";
import { SourceLink } from "@/components/map/ShapeSources";
import { useDates } from "@/lib/use-dates";

/**
 * How to give public comment at the next meeting (#1495), in the agenda's
 * own words: quoted, marked with the agenda's language, its links
 * followable, and cited to the agenda with the day it was read. Nothing is
 * paraphrased, so nothing can be got wrong in the retelling.
 *
 * The first paragraph, which agendas use to say the ways to comment, shows
 * at once; the rest (each way's details) opens from a disclosure button, so
 * a long passage doesn't bury the rest of the band on a phone.
 */
export function PublicComment({
  comment,
}: Readonly<{ comment: MeetingPublicComment }>) {
  const { retrievedOn } = useDates();
  const { t } = useTranslation("map");
  const [open, setOpen] = useState(false);
  const more = useId();
  const [first, ...rest] = agendaParagraphs(comment.text);
  return (
    <div className="mt-3" data-testid="public-comment">
      <h4 className="mt-1 text-sm font-semibold text-content-dim">
        {t("countyView.act.howToComment")}
      </h4>
      <p className="text-xs text-content-dim">
        {t("countyView.act.commentFromAgenda")}
      </p>
      <blockquote
        cite={comment.sourceUrl}
        lang={comment.language ?? undefined}
        className="mt-2 space-y-2 border-l-2 border-line pl-3 text-sm text-content"
      >
        {first && (
          <p className="break-words">
            <AgendaText text={first.text} />
          </p>
        )}
        {rest.length > 0 && (
          <div id={more} hidden={!open} className="space-y-2">
            {/* Keyed by where each starts: an agenda can repeat a line. */}
            {rest.map((paragraph) => (
              <p key={paragraph.at} className="break-words">
                <AgendaText text={paragraph.text} />
              </p>
            ))}
          </div>
        )}
      </blockquote>
      {rest.length > 0 && (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={more}
          onClick={() => setOpen((was) => !was)}
          className="mt-2 text-sm font-semibold text-content underline underline-offset-2"
        >
          {t(
            open ? "countyView.act.commentLess" : "countyView.act.commentMore",
          )}
        </button>
      )}
      <p className="mt-2 text-xs text-content-dim">
        <SourceLink
          source={{
            name: t("countyView.act.commentSource"),
            url: comment.sourceUrl,
            retrievedAt: comment.retrievedAt,
          }}
        >
          {t("countyView.act.commentSource")}
        </SourceLink>
        {", "}
        {t("countyView.figures.retrieved", {
          date: retrievedOn(comment.retrievedAt),
        })}
      </p>
    </div>
  );
}

/** A paragraph, its addresses as links. */
function AgendaText({ text }: Readonly<{ text: string }>) {
  return (
    <>
      {agendaParts(text).map((part) =>
        part.kind === "link" ? (
          <a
            key={part.at}
            href={part.href}
            className="underline underline-offset-2"
            {...(part.href.startsWith("https://") && {
              target: "_blank",
              rel: "noopener noreferrer",
            })}
          >
            {part.text}
          </a>
        ) : (
          <span key={part.at}>{part.text}</span>
        ),
      )}
    </>
  );
}
