"use client";

import { useTranslation } from "react-i18next";

import { useState } from "react";
import { useQuery } from "@apollo/client/react";
import {
  GET_INDEPENDENT_EXPENDITURES,
  IndependentExpendituresData,
  IndependentExpenditure,
} from "@/lib/graphql/region";
import { formatCurrency } from "@/lib/format";
import { RegionPageHeader } from "@/components/region/RegionPageHeader";
import { Pagination } from "@/components/region/Pagination";
import { SupportOpposeBadge } from "@/components/region/SupportOpposeBadge";
import {
  LoadingSkeleton,
  ErrorState,
  EmptyState,
} from "@/components/region/ListStates";
import { FinanceDisclaimer } from "@/components/region/FinanceDisclaimer";
import { useDates } from "@/lib/use-dates";

const PAGE_SIZE = 10;

function IndependentExpenditureCard({
  ie,
}: Readonly<{ ie: IndependentExpenditure }>) {
  const { formatDate } = useDates();
  const target = ie.candidateName || ie.propositionTitle;

  return (
    <div className="bg-surface rounded-lg p-6 transition-shadow">
      <div className="flex items-start justify-between gap-4">
        <div className="flex-1 min-w-0">
          <h3 className="text-lg font-semibold text-content">
            {ie.committeeName}
          </h3>
          {target && (
            <p className="mt-1 text-sm text-content-dim">
              {ie.candidateName ? "Candidate" : "Proposition"}: {target}
            </p>
          )}
          <p className="mt-1 text-sm text-content-dim">{formatDate(ie.date)}</p>
        </div>
        <div className="flex flex-col items-end gap-2 shrink-0">
          <span className="text-lg font-semibold text-content">
            {formatCurrency(ie.amount)}
          </span>
          <SupportOpposeBadge value={ie.supportOrOppose} />
        </div>
      </div>
      <div className="mt-4 text-sm text-content-dim">
        Source: {ie.sourceSystem}
      </div>
    </div>
  );
}

export default function IndependentExpendituresPage() {
  const { t } = useTranslation("region");
  const [page, setPage] = useState(0);
  const { data, loading, error } = useQuery<IndependentExpendituresData>(
    GET_INDEPENDENT_EXPENDITURES,
    {
      variables: { skip: page * PAGE_SIZE, take: PAGE_SIZE },
    },
  );

  const renderContent = () => {
    if (loading) return <LoadingSkeleton />;
    if (error) return <ErrorState entity="independent expenditures" />;
    if (data?.independentExpenditures.items.length === 0)
      return <EmptyState entity="independent expenditures" />;

    return (
      <>
        <div className="space-y-4">
          {data?.independentExpenditures.items.map((ie) => (
            <IndependentExpenditureCard key={ie.id} ie={ie} />
          ))}
        </div>
        <Pagination
          page={page}
          pageSize={PAGE_SIZE}
          total={data?.independentExpenditures.total || 0}
          hasMore={data?.independentExpenditures.hasMore || false}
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
          { label: t("pages.independentExpenditures.title") },
        ]}
        title={t("pages.independentExpenditures.title")}
        meta={t("pages.independentExpenditures.meta")}
      />
      {renderContent()}
      {/* Every finance surface names its sources and says its links are
          automated, not allegations (#962). */}
      <FinanceDisclaimer className="mt-8" />
    </div>
  );
}
