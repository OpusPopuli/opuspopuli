"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import { useDates } from "@/lib/use-dates";
import type {
  DocumentAnalysis,
  LinkedProposition,
} from "@/lib/graphql/documents";

function getCompletenessBarColor(score: number): string {
  if (score > 80) return "bg-positive-solid";
  if (score >= 50) return "bg-warning-solid";
  return "bg-danger-solid";
}

function getCompletenessTextColor(score: number): string {
  if (score > 80) return "text-positive";
  if (score >= 50) return "text-warning";
  return "text-danger";
}

interface AnalysisDisplayProps {
  analysis: DocumentAnalysis;
  linkedPropositions?: LinkedProposition[];
  fromCache?: boolean;
}

export function AnalysisDisplay({
  analysis,
  linkedPropositions = [],
  fromCache = false,
}: AnalysisDisplayProps) {
  const { t } = useTranslation("petition");
  const { formatDate, retrievedOn } = useDates();
  const [now] = useState(() => Date.now());

  const primaryMatch = linkedPropositions[0];
  const additionalMatches = linkedPropositions.slice(1);

  return (
    <div className="space-y-6">
      {/* Match hero — the payoff. When a scan links to a real measure, lead
          with it: this is what the citizen is being asked to sign. */}
      {primaryMatch && (
        <Link
          // prefetch-ok: the primary match is a single CTA; the
          // additionalMatches list below disables prefetch
          href={`/region/propositions/${primaryMatch.propositionId}`}
          // bg-ink + text-paper/accent are FIXED tokens (never theme-flip), so
          // the gold-on-ink / paper-on-ink contrast is WCAG-valid on any
          // surface. Theme-relative tokens (inverse-surface, content-dim) can
          // invert to light here and fail contrast — hence the explicit ink.
          className="block relative overflow-hidden rounded-2xl bg-ink ring-1 ring-accent/40 p-5 transition-shadow hover:ring-accent/70"
        >
          <span
            className="pointer-events-none absolute -right-6 -top-6 h-24 w-24 rounded-full bg-accent/10"
            aria-hidden="true"
          />
          <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-accent">
            <span aria-hidden="true">&#10022;</span>
            {t("results.matched")}
          </p>
          <h2 className="font-display text-xl font-bold text-paper mt-2 leading-snug">
            {primaryMatch.title}
          </h2>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-paper/15 text-paper">
              {primaryMatch.status}
            </span>
            <span className="text-xs px-2 py-0.5 rounded-full bg-paper/10 text-paper/70">
              {/* #1074: three sources now, not two. A retrieval link ties
                  the scan to a filing by measured similarity, which is a
                  stronger claim than the substring match `auto_analysis`
                  represents — and labelling either of them "linked manually"
                  would be simply false. */}
              {linkSourceLabel(primaryMatch.linkSource, t)}
            </span>
            {primaryMatch.electionDate && (
              <span className="text-xs text-paper/70">
                {formatDate(primaryMatch.electionDate)}
              </span>
            )}
          </div>
          {primaryMatch.summary && (
            <p className="text-sm text-paper/80 mt-3 leading-relaxed">
              {primaryMatch.summary}
            </p>
          )}
          <p className="text-xs italic text-paper/70 mt-3">
            {t("results.signingExplainer")}
          </p>
          <span className="inline-block text-sm font-medium text-accent mt-3">
            {t("results.viewMeasure")} &rarr;
          </span>
        </Link>
      )}

      {/* Raw OCR text is intentionally not shown: for a photographed petition
          it is often jumbled/low-confidence and reads as broken to a citizen,
          even when the AI summary below is sound. The extracted text still
          drives the analysis and the share text — it just isn't displayed. */}

      {/* Summary */}
      <div>
        <h2 className="text-lg font-semibold text-content mb-2">
          {t("results.summary")}
        </h2>
        <p className="text-content-dim leading-relaxed">{analysis.summary}</p>
      </div>

      {/* Key Points */}
      {analysis.keyPoints.length > 0 && (
        <div>
          <h3 className="text-md font-semibold text-content mb-2">
            {t("results.keyPoints")}
          </h3>
          <ul className="space-y-2">
            {analysis.keyPoints.map((point) => (
              <li
                key={point}
                className="flex items-start gap-2 text-content-dim"
              >
                <span className="text-accent mt-1 flex-shrink-0">&#8226;</span>
                <span>{point}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Actual Effect */}
      {analysis.actualEffect && (
        <div>
          <h3 className="text-md font-semibold text-content mb-2">
            {t("results.actualEffect")}
          </h3>
          <p className="text-content-dim">{analysis.actualEffect}</p>
        </div>
      )}

      {/* Potential Concerns */}
      {analysis.potentialConcerns && analysis.potentialConcerns.length > 0 && (
        <div>
          <h3 className="text-md font-semibold text-warning mb-2">
            {t("results.concerns")}
          </h3>
          <ul className="space-y-1">
            {analysis.potentialConcerns.map((concern) => (
              <li
                key={concern}
                className="flex items-start gap-2 text-content-dim"
              >
                <span className="text-warning mt-1 flex-shrink-0">&#9888;</span>
                <span>{concern}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Beneficiaries */}
      {analysis.beneficiaries && analysis.beneficiaries.length > 0 && (
        <div>
          <h3 className="text-md font-semibold text-positive mb-2">
            {t("results.beneficiaries")}
          </h3>
          <ul className="space-y-1">
            {analysis.beneficiaries.map((b) => (
              <li key={b} className="text-content-dim">
                &#8226; {b}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Potentially Harmed */}
      {analysis.potentiallyHarmed && analysis.potentiallyHarmed.length > 0 && (
        <div>
          <h3 className="text-md font-semibold text-danger mb-2">
            {t("results.potentiallyHarmed")}
          </h3>
          <ul className="space-y-1">
            {analysis.potentiallyHarmed.map((h) => (
              <li key={h} className="text-content-dim">
                &#8226; {h}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Related Measures — the PRIMARY match is shown in the hero above; here
          we list any ADDITIONAL matches plus unlinked measure mentions. */}
      {(additionalMatches.length > 0 ||
        (analysis.relatedMeasures && analysis.relatedMeasures.length > 0)) && (
        <div>
          <h3 className="text-md font-semibold text-content-dim mb-2">
            {t("results.relatedMeasures")}
          </h3>

          {/* Additional linked propositions as clickable cards */}
          {additionalMatches.length > 0 && (
            <div className="space-y-2 mb-3">
              {additionalMatches.map((prop) => (
                <Link
                  key={prop.id}
                  href={`/region/propositions/${prop.propositionId}`}
                  prefetch={false}
                  className="block bg-ink hover:opacity-90 rounded-lg p-3 transition-opacity"
                >
                  <div className="flex items-center justify-between">
                    <p className="text-sm text-paper font-medium truncate">
                      {prop.title}
                    </p>
                    <span className="text-xs px-2 py-0.5 rounded-full bg-paper/15 text-paper ml-2 flex-shrink-0">
                      {linkSourceLabel(prop.linkSource, t)}
                    </span>
                  </div>
                  <p className="text-sm text-paper/70 mt-1">
                    {prop.status}
                    {prop.electionDate && ` · ${formatDate(prop.electionDate)}`}
                  </p>
                </Link>
              ))}
            </div>
          )}

          {/* Unmatched text items (measures not yet linked to DB records) */}
          {analysis.relatedMeasures && analysis.relatedMeasures.length > 0 && (
            <ul className="space-y-1">
              {analysis.relatedMeasures
                .filter(
                  (m) =>
                    !linkedPropositions.some(
                      (lp) => lp.matchedText?.toLowerCase() === m.toLowerCase(),
                    ),
                )
                .map((m) => (
                  <li key={m} className="text-content-dim">
                    &#8226; {m}
                  </li>
                ))}
            </ul>
          )}
        </div>
      )}

      {/* Entities */}
      {analysis.entities.length > 0 && (
        <div>
          <h3 className="text-md font-semibold text-content-dim mb-2">
            {t("results.entities")}
          </h3>
          <div className="flex flex-wrap gap-2">
            {analysis.entities.map((entity) => (
              <span
                key={entity}
                className="text-content border border-line px-3 py-1 rounded-full text-sm"
              >
                {entity}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Data Completeness (#425) */}
      {analysis.completenessScore != null && (
        <div>
          <h3 className="text-md font-semibold text-content-dim mb-2">
            {t("results.dataCompleteness")}
          </h3>
          <div className="flex items-center gap-3 mb-2">
            <div className="flex-1 bg-surface-alt rounded-full h-2.5">
              <div
                className={`h-2.5 rounded-full ${getCompletenessBarColor(analysis.completenessScore)}`}
                style={{ width: `${analysis.completenessScore}%` }}
              />
            </div>
            <span
              className={`text-sm font-medium ${getCompletenessTextColor(analysis.completenessScore)}`}
            >
              {t("results.completenessScore", {
                score: analysis.completenessScore,
              })}
            </span>
          </div>
          {analysis.completenessDetails && (
            <p className="text-sm text-content-dim mb-2">
              {t("results.completenessExplanation", {
                available: analysis.completenessDetails.availableCount,
                ideal: analysis.completenessDetails.idealCount,
              })}
            </p>
          )}
          {analysis.completenessDetails &&
            analysis.completenessDetails.missingItems.length > 0 && (
              <details className="mt-2">
                <summary className="text-xs text-warning cursor-pointer hover:text-warning-strong">
                  {t("results.whatWouldImprove")}
                </summary>
                <ul className="mt-1 space-y-1 pl-4">
                  {analysis.completenessDetails.missingItems.map((item) => (
                    <li
                      key={item}
                      className="text-xs text-content-dim list-disc"
                    >
                      {item}
                    </li>
                  ))}
                </ul>
              </details>
            )}
        </div>
      )}

      {/* Data Sources (#423) */}
      {analysis.sources && analysis.sources.length > 0 && (
        <details>
          <summary className="text-md font-semibold text-content-dim cursor-pointer hover:text-content">
            {t("results.dataSources")}
          </summary>
          <div className="mt-2 space-y-2">
            {analysis.sources.map((source) => {
              const accessedDate = new Date(source.accessedAt);
              const ageMs = now - accessedDate.getTime();
              const ageDays = ageMs / (1000 * 60 * 60 * 24);
              const getFreshnessStyle = (days: number) => {
                if (days < 1) return "bg-positive-surface text-positive";
                if (days < 7) return "bg-warning-surface text-warning";
                return "bg-danger-surface text-danger";
              };
              const getFreshnessLabel = (days: number) => {
                if (days < 1) return t("results.sourceFresh");
                if (days < 7) return t("results.sourceAging");
                return t("results.sourceStale");
              };
              const freshnessClass = getFreshnessStyle(ageDays);
              const freshnessLabel = getFreshnessLabel(ageDays);

              return (
                <div
                  key={source.name}
                  className="flex items-center justify-between rounded-lg px-3 py-2 border border-line"
                >
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-content truncate">
                      {source.name}
                    </p>
                    <p className="text-sm text-content-dim">
                      {t("results.sourceAccessedAt", {
                        date: retrievedOn(source.accessedAt),
                      })}
                    </p>
                  </div>
                  <span
                    className={`text-xs px-2 py-0.5 rounded-full ml-2 flex-shrink-0 ${freshnessClass}`}
                  >
                    {freshnessLabel}
                  </span>
                </div>
              );
            })}
          </div>
        </details>
      )}

      {/* Provider info footer */}
      <div className="text-xs text-content-dim pt-4 border-t border-line">
        <p>
          {t("results.analyzedBy", {
            provider: analysis.provider,
            model: analysis.model,
          })}
          {fromCache && ` (${t("results.cachedResult")})`}
        </p>
        {/* Prompt version (#424) */}
        {analysis.promptHash && (
          <p
            className="mt-1"
            title={t("results.promptVersionTooltip", {
              version: analysis.promptVersion ?? "unknown",
              hash: analysis.promptHash.slice(0, 8),
            })}
          >
            {t("results.promptVersion", {
              hash: analysis.promptHash.slice(0, 8),
            })}{" "}
            <a
              href="/transparency/prompt-charter"
              className="text-info hover:text-info-strong underline"
            >
              {t("results.promptCharter")}
            </a>
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * How a scan came to be linked to a measure.
 *
 * Three sources since #1074, and the distinction is not cosmetic:
 *  - `auto_retrieval` — embedding similarity above a measured threshold. The
 *    link carries a real cosine score.
 *  - `auto_analysis`  — the legacy substring match over the LLM's
 *    `relatedMeasures`, every one of which carries a hardcoded confidence.
 *  - `user_manual`    — a person said so.
 *
 * Before this, anything that was not `auto_analysis` rendered as "linked
 * manually", so a retrieval match would have claimed a human made it.
 */
function linkSourceLabel(source: string, t: (key: string) => string): string {
  if (source === "auto_retrieval") return t("results.linkedByMatch");
  if (source === "auto_analysis") return t("results.linkedAutomatically");
  return t("results.linkedManually");
}
