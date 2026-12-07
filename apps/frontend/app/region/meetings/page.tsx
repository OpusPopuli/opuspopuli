"use client";

import { useTranslation } from "react-i18next";

import { useState } from "react";
import { useQuery } from "@apollo/client/react";
import { dateLocaleOf } from "@/lib/format";
import { GET_MEETINGS, MeetingsData, Meeting } from "@/lib/graphql/region";
import { RegionPageHeader } from "@/components/region/RegionPageHeader";
import { Pagination } from "@/components/region/Pagination";
import {
  LoadingSkeleton,
  ErrorState,
  EmptyState,
} from "@/components/region/ListStates";

const PAGE_SIZE = 10;

function MeetingCard({ meeting }: Readonly<{ meeting: Meeting }>) {
  const { i18n } = useTranslation();
  const locale = dateLocaleOf(i18n.language);
  const scheduledAt = new Date(meeting.scheduledAt);
  const isPast = scheduledAt < new Date();

  const formattedDate = scheduledAt.toLocaleDateString(locale, {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  const formattedTime = scheduledAt.toLocaleTimeString(locale, {
    hour: "numeric",
    minute: "2-digit",
  });

  return (
    <div className="bg-surface rounded-lg p-6 transition-shadow">
      <div className="flex items-start gap-4">
        {/* Date Badge */}
        <div
          className={`flex-shrink-0 w-16 h-16 rounded-lg flex flex-col items-center justify-center ${
            isPast ? "bg-surface-alt" : "bg-info-surface"
          }`}
        >
          <span
            className={`text-xs font-medium uppercase ${
              isPast ? "text-content-dim" : "text-info"
            }`}
          >
            {scheduledAt.toLocaleDateString(locale, { month: "short" })}
          </span>
          <span
            className={`text-xl font-bold ${
              isPast ? "text-content" : "text-info"
            }`}
          >
            {scheduledAt.getDate()}
          </span>
        </div>

        {/* Content */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="text-lg font-semibold text-content line-clamp-1">
              {meeting.title}
            </h3>
            {isPast && (
              <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-surface-alt text-content-dim">
                Past
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-content-dim">{meeting.body}</p>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-content-dim">
            <span>{formattedDate}</span>
            <span>{formattedTime}</span>
            {meeting.location && <span>{meeting.location}</span>}
          </div>
        </div>
      </div>

      {/* Links */}
      {(meeting.agendaUrl || meeting.videoUrl) && (
        <div className="mt-4 pt-4 border-t border-line flex items-center gap-4">
          {meeting.agendaUrl && (
            <a
              href={meeting.agendaUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-sm text-info hover:text-info-strong hover:underline"
            >
              <svg
                className="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
                />
              </svg>
              Agenda
            </a>
          )}
          {meeting.videoUrl && (
            <a
              href={meeting.videoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-sm text-info hover:text-info-strong hover:underline"
            >
              <svg
                className="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z"
                />
              </svg>
              Video
            </a>
          )}
        </div>
      )}
    </div>
  );
}

export default function MeetingsPage() {
  const { t } = useTranslation("region");
  const [page, setPage] = useState(0);
  const { data, loading, error } = useQuery<MeetingsData>(GET_MEETINGS, {
    variables: { skip: page * PAGE_SIZE, take: PAGE_SIZE },
  });

  const renderContent = () => {
    if (loading) return <LoadingSkeleton />;
    if (error) return <ErrorState entity="meetings" />;
    if (data?.meetings.items.length === 0)
      return <EmptyState entity="meetings" />;

    return (
      <>
        <div className="space-y-4">
          {data?.meetings.items.map((meeting) => (
            <MeetingCard key={meeting.id} meeting={meeting} />
          ))}
        </div>
        <Pagination
          page={page}
          pageSize={PAGE_SIZE}
          total={data?.meetings.total || 0}
          hasMore={data?.meetings.hasMore || false}
          onPageChange={setPage}
        />
      </>
    );
  };

  return (
    <div className="max-w-4xl mx-auto px-8 py-12">
      <RegionPageHeader
        segments={[{ label: t("pages.meetings.title") }]}
        title={t("pages.meetings.title")}
        meta={t("pages.meetings.meta")}
      />
      {renderContent()}
    </div>
  );
}
