"use client";

import { useTranslation } from "react-i18next";

import { useState } from "react";
import { useQuery } from "@apollo/client/react";
import {
  GET_EXPENDITURES,
  ExpendituresData,
  Expenditure,
} from "@/lib/graphql/region";
import { formatCurrency } from "@/lib/format";
import { RegionPageHeader } from "@/components/region/RegionPageHeader";
import { FinanceDisclaimer } from "@/components/region/FinanceDisclaimer";
import { Pagination } from "@/components/region/Pagination";
import { SupportOpposeBadge } from "@/components/region/SupportOpposeBadge";
import {
  LoadingSkeleton,
  ErrorState,
  EmptyState,
} from "@/components/region/ListStates";
import { useDates } from "@/lib/use-dates";

const PAGE_SIZE = 10;

function ExpenditureCard({
  expenditure,
}: Readonly<{ expenditure: Expenditure }>) {
  const { formatDate } = useDates();
  const { t } = useTranslation("region");

  return (
    <div className="bg-surface rounded-lg p-6 transition-shadow">
      <div className="flex items-start justify-between gap-4">
        <div className="flex-1 min-w-0">
          <h3 className="text-lg font-semibold text-content">
            {expenditure.payeeName ?? t("finance.payeeNotReported")}
          </h3>
          {/* Never pass a null date to formatDate: `new Date(null)` is the
              epoch, so the row would read "Jan 1, 1970" — a fabricated fact,
              and worse than the omission this admits (#991). The filer left it
              blank; say so. */}
          <p className="mt-1 text-sm text-content-dim">
            {expenditure.date
              ? formatDate(expenditure.date)
              : t("finance.dateNotReported")}
          </p>
          {expenditure.purposeDescription && (
            <p className="mt-2 text-sm text-content-dim line-clamp-2">
              {expenditure.purposeDescription}
            </p>
          )}
        </div>
        <div className="flex flex-col items-end gap-2 shrink-0">
          <span className="text-lg font-semibold text-content">
            {formatCurrency(expenditure.amount)}
          </span>
          <SupportOpposeBadge value={expenditure.supportOrOppose} />
        </div>
      </div>
      <div className="mt-4 text-sm text-content-dim">
        Source: {expenditure.sourceSystem}
      </div>
    </div>
  );
}

export default function ExpendituresPage() {
  const { t } = useTranslation("region");
  const [page, setPage] = useState(0);
  const { data, loading, error } = useQuery<ExpendituresData>(
    GET_EXPENDITURES,
    {
      variables: { skip: page * PAGE_SIZE, take: PAGE_SIZE },
    },
  );

  const renderContent = () => {
    if (loading) return <LoadingSkeleton />;
    if (error) return <ErrorState entity="expenditures" />;
    if (data?.expenditures.items.length === 0)
      return <EmptyState entity="expenditures" />;

    return (
      <>
        <div className="space-y-4">
          {data?.expenditures.items.map((expenditure) => (
            <ExpenditureCard key={expenditure.id} expenditure={expenditure} />
          ))}
        </div>
        <Pagination
          page={page}
          pageSize={PAGE_SIZE}
          total={data?.expenditures.total || 0}
          hasMore={data?.expenditures.hasMore || false}
          onPageChange={setPage}
        />
      </>
    );
  };

  return (
    <div className="max-w-4xl mx-auto px-8 py-12">
      <RegionPageHeader
        segments={[
          {
            label: t("pages.campaignFinance.title"),
            href: "/region/campaign-finance",
          },
          { label: t("pages.expenditures.title") },
        ]}
        title={t("pages.expenditures.title")}
        meta={t("pages.expenditures.meta")}
      />
      {renderContent()}
      {/* Every finance surface names its sources and says its links are
          automated, not allegations (#962). */}
      <FinanceDisclaimer className="mt-8" />
    </div>
  );
}
