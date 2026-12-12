"use client";

import { useState } from "react";
import Link from "next/link";
import { useQuery } from "@apollo/client/react";
import {
  GET_EMAIL_HISTORY,
  EmailHistoryData,
  EmailCorrespondence,
  EmailType,
  EmailStatus,
} from "@/lib/graphql/email";
import { useTranslation } from "react-i18next";
import { useDates } from "@/lib/use-dates";
import { localeOf } from "@/lib/format";

const PAGE_SIZE = 10;

const STATUS_STYLES: Record<EmailStatus, { bg: string; text: string }> = {
  PENDING: { bg: "bg-warning-surface", text: "text-warning" },
  SENT: { bg: "bg-info-surface", text: "text-info" },
  DELIVERED: { bg: "bg-positive-surface", text: "text-positive" },
  FAILED: { bg: "bg-danger-surface", text: "text-danger" },
  BOUNCED: { bg: "bg-warning-surface", text: "text-warning" },
};

/** Every type, in the order the filter offers them. */
const EMAIL_TYPES: readonly EmailType[] = [
  "REPRESENTATIVE_CONTACT",
  "CIVIC_UPDATE",
  "WELCOME",
  "ELECTION_REMINDER",
  "BALLOT_UPDATE",
  "ACCOUNT_ACTIVITY",
];

function StatusBadge({ status }: { readonly status: EmailStatus }) {
  const { t } = useTranslation("settings");
  const style = STATUS_STYLES[status];
  return (
    <span
      className={`px-2 py-0.5 text-xs font-medium rounded-full ${style.bg} ${style.text}`}
    >
      {t(`emailHistory.statuses.${status}`)}
    </span>
  );
}

function EmailCard({ email }: { readonly email: EmailCorrespondence }) {
  const { t } = useTranslation("settings");
  const { formatDate } = useDates();
  return (
    <div className="bg-surface rounded-lg border border-line p-4 transition-shadow">
      <div className="flex items-start justify-between gap-4">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1 flex-wrap">
            <StatusBadge status={email.status} />
            <span className="text-xs text-content-dim">
              {t(`emailHistory.types.${email.emailType}`)}
            </span>
            <span className="text-xs text-content-dim">
              {formatDate(email.createdAt)}
            </span>
          </div>
          <h3 className="font-medium text-content truncate">{email.subject}</h3>
          <p className="text-sm text-content-dim mt-1">
            {t("emailHistory.to", {
              recipient: email.recipientName || email.recipientEmail,
            })}
          </p>
          {email.bodyPreview && (
            <p className="text-sm text-content-dim mt-2 line-clamp-2">
              {email.bodyPreview}
            </p>
          )}
          {email.errorMessage && (
            <p className="text-sm text-danger mt-2">
              {t("emailHistory.error", { message: email.errorMessage })}
            </p>
          )}
        </div>
        {email.representativeId && (
          <Link
            href={`/region/representatives`}
            prefetch={false}
            className="text-sm text-info hover:underline flex-shrink-0"
          >
            {t("emailHistory.viewRep")}
          </Link>
        )}
      </div>
    </div>
  );
}

export default function EmailHistoryPage() {
  const { t, i18n } = useTranslation("settings");
  const nf = new Intl.NumberFormat(localeOf(i18n.language));
  const [page, setPage] = useState(0);
  const [typeFilter, setTypeFilter] = useState<EmailType | "">("");

  const { data, loading, error } = useQuery<EmailHistoryData>(
    GET_EMAIL_HISTORY,
    {
      variables: {
        skip: page * PAGE_SIZE,
        take: PAGE_SIZE,
        emailType: typeFilter || undefined,
      },
    },
  );

  const emails = data?.myEmailHistory?.items || [];
  const total = data?.myEmailHistory?.total || 0;
  const hasMore = data?.myEmailHistory?.hasMore || false;

  const renderContent = () => {
    if (loading) {
      return (
        <div className="space-y-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="animate-pulse">
              <div className="bg-surface-sunk rounded-lg h-24"></div>
            </div>
          ))}
        </div>
      );
    }

    if (error) {
      return (
        <div className="bg-danger-surface border border-danger-line rounded-lg p-6">
          <p className="text-danger">{t("emailHistory.loadError")}</p>
        </div>
      );
    }

    if (emails.length === 0) {
      return (
        <div className="bg-surface-alt border border-line rounded-lg p-8 text-center">
          <svg
            className="w-12 h-12 text-content-dim mx-auto mb-4"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={1.5}
              d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"
            />
          </svg>
          <p className="text-content-dim">{t("emailHistory.empty")}</p>
          <p className="text-sm text-content-dim mt-1">
            {t("emailHistory.emptyDescription")}
          </p>
        </div>
      );
    }

    return (
      <>
        <div className="space-y-4">
          {emails.map((email) => (
            <EmailCard key={email.id} email={email} />
          ))}
        </div>

        {/* Pagination */}
        <div className="mt-8 flex items-center justify-between">
          <p className="text-sm text-content-dim">
            {t("emailHistory.showing", {
              from: nf.format(page * PAGE_SIZE + 1),
              to: nf.format(Math.min((page + 1) * PAGE_SIZE, total)),
              total: nf.format(total),
            })}
          </p>
          <div className="flex gap-2">
            <button
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              disabled={page === 0}
              className="px-4 py-2 text-sm font-medium text-content bg-surface border border-line rounded-lg hover:bg-surface-alt disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {t("emailHistory.previous")}
            </button>
            <button
              onClick={() => setPage((p) => p + 1)}
              disabled={!hasMore}
              className="px-4 py-2 text-sm font-medium text-content bg-surface border border-line rounded-lg hover:bg-surface-alt disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {t("emailHistory.next")}
            </button>
          </div>
        </div>
      </>
    );
  };

  return (
    <div className="max-w-4xl mx-auto px-8 py-12">
      {/* Breadcrumb */}
      <nav className="mb-6">
        <Link
          href="/settings"
          className="text-sm text-info hover:text-info-strong hover:underline"
        >
          {t("nav.settings")}
        </Link>
        <span className="mx-2 text-content-dim">/</span>
        <span className="text-sm text-content-dim">
          {t("emailHistory.breadcrumb")}
        </span>
      </nav>

      {/* Header */}
      <div className="mb-8">
        <h1 className="text-3xl font-bold text-content">
          {t("emailHistory.title")}
        </h1>
        <p className="mt-2 text-content-dim">{t("emailHistory.subtitle")}</p>
      </div>

      {/* Filter */}
      <div className="mb-6 flex items-center gap-2">
        <label htmlFor="email-type-filter" className="text-sm text-content-dim">
          {t("emailHistory.filterLabel")}
        </label>
        <select
          id="email-type-filter"
          value={typeFilter}
          onChange={(e) => {
            setTypeFilter(e.target.value as EmailType | "");
            setPage(0);
          }}
          className="px-3 py-2 text-sm border border-line rounded-lg bg-surface focus:border-content focus:ring-1 focus:ring-content outline-none"
        >
          <option value="">{t("emailHistory.allTypes")}</option>
          {EMAIL_TYPES.map((type) => (
            <option key={type} value={type}>
              {t(`emailHistory.types.${type}`)}
            </option>
          ))}
        </select>
      </div>

      {/* Content */}
      {renderContent()}
    </div>
  );
}
