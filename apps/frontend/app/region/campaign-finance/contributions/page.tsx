"use client";

import { useTranslation } from "react-i18next";

import { useState } from "react";
import { useQuery } from "@apollo/client/react";
import {
  GET_CONTRIBUTIONS,
  ContributionsData,
  Contribution,
} from "@/lib/graphql/region";
import { formatCurrency } from "@/lib/format";
import { RegionPageHeader } from "@/components/region/RegionPageHeader";
import { FinanceDisclaimer } from "@/components/region/FinanceDisclaimer";
import { Pagination } from "@/components/region/Pagination";
import {
  LoadingSkeleton,
  ErrorState,
  EmptyState,
} from "@/components/region/ListStates";
import { useDates } from "@/lib/use-dates";

const PAGE_SIZE = 10;

function DonorTypeBadge({ type }: { readonly type: string }) {
  const styles: Record<string, { bg: string; text: string }> = {
    individual: { bg: "bg-info-surface", text: "text-info" },
    committee: { bg: "bg-cat-purple-surface", text: "text-cat-purple" },
    party: { bg: "bg-warning-surface", text: "text-warning" },
    other: { bg: "bg-surface-alt", text: "text-content" },
  };
  const style = styles[type] || styles.other;
  return (
    <span
      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${style.bg} ${style.text}`}
    >
      {type}
    </span>
  );
}

function ContributionCard({
  contribution,
}: Readonly<{ contribution: Contribution }>) {
  const { formatDate } = useDates();
  return (
    <div className="bg-surface rounded-lg p-6 transition-shadow">
      <div className="flex items-start justify-between gap-4">
        <div className="flex-1 min-w-0">
          <h3 className="text-lg font-semibold text-content">
            {contribution.donorName}
          </h3>
          <p className="mt-1 text-sm text-content-dim">
            {formatDate(contribution.date)}
          </p>
        </div>
        <div className="flex flex-col items-end gap-2 shrink-0">
          <span className="text-lg font-semibold text-content">
            {formatCurrency(contribution.amount)}
          </span>
          <DonorTypeBadge type={contribution.donorType} />
        </div>
      </div>
      <div className="mt-4 text-sm text-content-dim">
        Source: {contribution.sourceSystem}
      </div>
    </div>
  );
}

export default function ContributionsPage() {
  const { t } = useTranslation("region");
  const [page, setPage] = useState(0);
  const { data, loading, error } = useQuery<ContributionsData>(
    GET_CONTRIBUTIONS,
    {
      variables: { skip: page * PAGE_SIZE, take: PAGE_SIZE },
    },
  );

  const renderContent = () => {
    if (loading) return <LoadingSkeleton />;
    if (error) return <ErrorState entity="contributions" />;
    if (data?.contributions.items.length === 0)
      return <EmptyState entity="contributions" />;

    return (
      <>
        <div className="space-y-4">
          {data?.contributions.items.map((contribution) => (
            <ContributionCard
              key={contribution.id}
              contribution={contribution}
            />
          ))}
        </div>
        <Pagination
          page={page}
          pageSize={PAGE_SIZE}
          total={data?.contributions.total || 0}
          hasMore={data?.contributions.hasMore || false}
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
          { label: t("pages.contributions.title") },
        ]}
        title={t("pages.contributions.title")}
        meta={t("pages.contributions.meta")}
      />
      {renderContent()}
      {/* Every finance surface names its sources and says its links are
          automated, not allegations (#962). */}
      <FinanceDisclaimer className="mt-8" />
    </div>
  );
}
