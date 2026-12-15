"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import { AiReceipt } from "@/components/ai/AiReceipt";
import type { ExplanationReceipt } from "@/lib/graphql/relevance-provenance";

export interface BriefingCounts {
  readonly bills: number;
  readonly reps: number;
  readonly committees: number;
  readonly propositions: number;
}

export interface BriefingGreetingProps {
  /**
   * User's first name from `myProfile.firstName`. Null when the user
   * hasn't shared a name — the greeting drops to the no-name branch.
   */
  readonly firstName?: string | null;
  readonly counts: BriefingCounts;
  /**
   * Number of bills with legislative action in the last 60 days, or an
   * action scheduled (actionability >= 0.5; recency of the last action, not
   * an open vote or comment window). Derived by the parent from the bill
   * feed's `axisScores`. Zero
   * suppresses the urgency line; the greeting falls through to the
   * neutral summary.
   */
  readonly urgentBillCount?: number;
  /**
   * Optional LLM-polished briefing-summary paragraph (#849 Phase 2).
   * When present and non-empty, this REPLACES the static Phase 1
   * mission line + count summary — the LLM weaves the same data into a
   * warmer paragraph that's still descriptive (validator on the backend
   * enforces commitment 4). Null/empty falls back to the Phase 1
   * template so the greeting block NEVER breaks.
   */
  readonly llmSummary?: string | null;
  /**
   * "How this was made" for `llmSummary` (#1452). Shown under the LLM
   * paragraph only: the template fallback was written by people.
   */
  readonly llmSummaryReceipt?: ExplanationReceipt | null;
  /**
   * Override for testing — when omitted the component reads the local
   * clock for the time-of-day greeting selection. Tests inject a fixed
   * hour so the assertions don't depend on wall-clock time.
   */
  readonly nowHour?: number;
}

/**
 * Personalized briefing greeting (#849 Phase 1, deterministic template).
 *
 * Anchors trust at the top of `/me/briefing` by:
 *   - addressing the user by their first name when available,
 *   - acknowledging time of day so the page feels alive,
 *   - summarizing what's below the fold (count + the most urgent item),
 *   - keeping copy strictly descriptive — never persuasive ("here's
 *     what's below", never "you should care about X"). Commitment 4
 *     ("we will never use your information to target you politically")
 *     is enforced at the i18n catalog: all greeting strings are
 *     hand-authored and reviewed; nothing is generated at render time.
 *
 * No-name branch uses different copy per language for inclusion
 * reasons:
 *   - EN: "Hello, neighbor" — civic in spirit, no legal-status claim
 *     ("citizen" excludes permanent residents, DACA, asylum-seeking,
 *     undocumented users — see §10 commitment 8 + planning doc §4.4
 *     immigration concern).
 *   - ES: no address-word — Spanish "vecino/vecina" is gendered and
 *     we don't ask T1/T2 for gender. The time-of-day phrase
 *     ("Buenos días", "Buenas tardes", "Buenas noches") carries the
 *     greeting alone.
 *
 * Phase 2 (#849 follow-up) will swap the summary sentence for an
 * LLM-polished version with activity context — this component stays
 * as the always-on fallback when the LLM field is null / validator
 * rejected / cache miss. The template surface here MUST keep working
 * standalone.
 */
export function BriefingGreeting({
  firstName,
  counts,
  urgentBillCount = 0,
  llmSummary,
  llmSummaryReceipt,
  nowHour,
}: BriefingGreetingProps) {
  const { t, i18n } = useTranslation("briefing");
  const trimmedName = firstName?.trim() || null;
  const hour = nowHour ?? new Date().getHours();
  const timeKey = pickTimeOfDayKey(hour);
  const isSpanish = i18n.language.startsWith("es");

  const greetingLine = renderGreeting({
    timeKey,
    firstName: trimmedName,
    isSpanish,
    t,
  });
  const summaryLine = t("greeting.summary", {
    billCount: counts.bills,
    repCount: counts.reps,
    committeeCount: counts.committees,
    propositionCount: counts.propositions,
  });
  const urgentLine =
    urgentBillCount > 0
      ? t("greeting.urgentCallout", { count: urgentBillCount })
      : null;

  return (
    <section
      aria-labelledby="briefing-greeting-heading"
      data-testid="briefing-greeting"
      className="rounded-lg border border-line bg-surface-alt px-5 py-5 sm:px-6 sm:py-6"
    >
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div className="min-w-0">
          <h1
            id="briefing-greeting-heading"
            className="text-2xl sm:text-3xl font-bold text-content"
          >
            {greetingLine}
          </h1>
          {llmSummary && llmSummary.trim().length > 0 ? (
            // Phase 2: the LLM paragraph weaves the counts + urgency
            // into a single warm narrative. Validator on the backend
            // already enforced commitment-4 vocab; the frontend trusts
            // the field is safe-to-render or null.
            <>
              <p
                className="mt-2 text-sm sm:text-base text-content"
                data-testid="briefing-greeting-llm-summary"
              >
                {llmSummary}
              </p>
              {llmSummaryReceipt && (
                <AiReceipt
                  provenance={llmSummaryReceipt.provenance}
                  madeFrom={llmSummaryReceipt.madeFrom}
                />
              )}
            </>
          ) : (
            // Phase 1 fallback: static mission line + deterministic
            // count summary + urgent callout. Renders on null LLM
            // (cache miss / validator rejection / LLM failure) so the
            // greeting block never breaks.
            <>
              <p
                className="mt-2 text-sm sm:text-base text-content italic"
                data-testid="briefing-greeting-template-mission"
              >
                {t("greeting.mission")}
              </p>
              <p className="mt-2 text-sm sm:text-base text-content-dim">
                {summaryLine}
              </p>
              {urgentLine && (
                <p className="mt-1 text-sm sm:text-base font-medium text-content">
                  {urgentLine}
                </p>
              )}
            </>
          )}
        </div>
        <Link
          href="/region"
          aria-label={t("page.browseAllAria")}
          className="text-sm font-medium text-content hover:underline whitespace-nowrap shrink-0"
        >
          {t("page.browseAllLink")}
        </Link>
      </div>
    </section>
  );
}

type TimeOfDayKey = "morning" | "afternoon" | "evening";

/**
 * Bucket the hour-of-day into a greeting register. The boundaries
 * match common civic-comms convention (5am-noon / noon-6pm / 6pm-5am)
 * — slightly looser than "professional" thresholds because the page
 * is read at all hours and "Good evening" reads warmer at 5pm than
 * "Good afternoon" does at 7pm.
 */
function pickTimeOfDayKey(hour: number): TimeOfDayKey {
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 18) return "afternoon";
  return "evening";
}

interface RenderGreetingArgs {
  timeKey: TimeOfDayKey;
  firstName: string | null;
  isSpanish: boolean;
  t: ReturnType<typeof useTranslation>["t"];
}

/**
 * Pick the right i18n key for the (timeKey, firstName, language)
 * combination. Spanish drops the address-word when no first name is
 * known (gender-agnostic time-of-day phrase carries it alone); English
 * uses "Hello, neighbor" / "Good morning, neighbor" / etc.
 */
function renderGreeting({
  timeKey,
  firstName,
  isSpanish,
  t,
}: RenderGreetingArgs): string {
  if (firstName) {
    return t(`greeting.named.${timeKey}`, { firstName });
  }
  if (isSpanish) {
    return t(`greeting.timeOnly.${timeKey}`);
  }
  return t(`greeting.neighbor.${timeKey}`);
}
