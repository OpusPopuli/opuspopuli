"use client";

/**
 * AI-generated activity summary card. Renders at the top of Layer 3
 * on the rep + committee detail pages to give a low-info voter a
 * 2-3 sentence narrative of what the entity has been doing,
 * grounded in the structured action records the linker produces.
 *
 * Carries the same "AI-generated" affordance treatment as the
 * existing rep bio so users always know which content is
 * deterministic vs. machine-summarized. Provenance footer shows the
 * window and the generated-at timestamp.
 *
 * Issue #665.
 */

import { useTranslation } from "react-i18next";
import { AiGeneratedBadge } from "@/components/ai/AiGeneratedBadge";
import { AiReceipt } from "@/components/ai/AiReceipt";
import type { AiProvenance } from "@/lib/graphql/region";
import type { TFunction } from "i18next";
import { useDates } from "@/lib/use-dates";

interface Props {
  readonly summary?: string;
  readonly generatedAt?: string;
  readonly windowDays?: number;
  /** The summary's receipt (#1450). */
  readonly provenance?: AiProvenance | null;
}

export function ActivitySummary({
  summary,
  generatedAt,
  windowDays,
  provenance,
}: Props) {
  const { t } = useTranslation("common");
  const { formatDate } = useDates();
  if (!summary || summary.trim().length === 0) return null;

  const generated = generatedLine(
    t,
    generatedAt ? formatDate(generatedAt) : null,
    windowDays,
  );

  return (
    <section
      aria-label={t("activitySummary.label")}
      className="mb-6 bg-warning-surface/40 border border-warning-line rounded-lg p-5"
    >
      <div className="flex items-center gap-2 mb-2">
        <AiGeneratedBadge kind={provenance?.kind ?? "AI"} />
        <span className="text-[11px] uppercase tracking-wider font-bold text-content-dim">
          {t("activitySummary.heading")}
        </span>
      </div>
      <p className="text-content-dim leading-relaxed whitespace-pre-line">
        {summary}
      </p>
      {generated && (
        <p className="mt-3 text-[11px] text-content-dim italic">
          {generated} {t("activitySummary.caution")}
        </p>
      )}
      <AiReceipt
        provenance={provenance}
        madeFrom={t("aiReceipt.madeFrom.legislativeActions")}
      />
    </section>
  );
}

/** When the summary was made and over how long, as far as either is known. */
function generatedLine(
  t: TFunction,
  date: string | null,
  days: number | undefined,
): string | null {
  if (date && days) {
    return t("activitySummary.generatedOnOver", { date, count: days });
  }
  if (date) return t("activitySummary.generatedOn", { date });
  if (days) return t("activitySummary.generatedOver", { count: days });
  return null;
}
