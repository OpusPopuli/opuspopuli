"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import type { RankedBill } from "./useBillBriefing";
import { RelevanceChip } from "./RelevanceChip";
import { WhyThisPanel } from "./WhyThisPanel";
import { explanationReceipt } from "@/lib/graphql/relevance-provenance";

interface BillBriefingCardProps {
  readonly item: RankedBill;
}

/**
 * Compact non-featured card. Reuses the same Why-this disclosure
 * and the same #751/#753 stub slots as the hero but in a tighter
 * row meant for stacks of 4–9 underneath the hero.
 */
export function BillBriefingCard({ item }: BillBriefingCardProps) {
  const { t } = useTranslation("briefing");
  const { bill, result } = item;
  if (!bill) return null;

  const summary = bill.subject ?? bill.lastAction ?? null;

  return (
    <article className="rounded-lg border border-line bg-surface p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <Link
            href={`/region/bills/${bill.id}`}
            prefetch={false}
            className="block text-base font-semibold text-content hover:underline transition-colors line-clamp-2"
          >
            {bill.title}
          </Link>
          <p className="mt-0.5 text-sm text-content-dim">
            {bill.billNumber} · {bill.sessionYear}
            {bill.status ? ` · ${bill.status}` : ""}
          </p>
        </div>
        <RelevanceChip score={result.relevanceScore} />
      </div>
      {summary && (
        <p className="mt-2 text-sm text-content-dim line-clamp-2">{summary}</p>
      )}
      <div className="mt-2">
        <WhyThisPanel
          axisScores={result.axisScores}
          scopeId={bill.id}
          llmExplanation={result.relevanceExplanation}
          receipt={explanationReceipt(
            result.relevanceExplanationProvenance,
            t("whyThis.madeFrom.bill"),
          )}
          signals={result.contributingSignals}
          sourceDocumentUrl={result.sourceDocumentUrl}
        />
      </div>
    </article>
  );
}
