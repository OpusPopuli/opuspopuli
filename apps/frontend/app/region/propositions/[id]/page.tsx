"use client";

import { useTranslation } from "react-i18next";

import { useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useQuery } from "@apollo/client/react";
import {
  GET_PROPOSITION,
  PropositionData,
  IdVars,
  type Proposition,
  type PropositionAnalysisClaim,
  type CitizenAction,
  type CivicsLifecycleStage,
} from "@/lib/graphql/region";
import {
  GET_PETITION_DOCUMENTS_FOR_PROPOSITION,
  type PetitionDocumentsForPropositionData,
} from "@/lib/graphql/documents";
import { RegionPageHeader } from "@/components/region/RegionPageHeader";
import { AccountPrompt } from "@/components/region/AccountPrompt";
import { RegionDetailShell } from "@/components/region/RegionDetailShell";
import { SectionTitle } from "@/components/region/SectionTitle";
import { ComingSoon } from "@/components/region/ComingSoon";
import { LayerButton } from "@/components/region/LayerButton";
import { LayerNav } from "@/components/region/LayerNav";
import { YesNoOutcomeCard } from "@/components/region/YesNoOutcomeCard";
import { ClaimAttribution } from "@/components/region/ClaimAttribution";
import { SegmentedFullText } from "@/components/region/SegmentedFullText";
import { PropositionFundingSection } from "@/components/region/PropositionFundingSection";
import { CivicTerm } from "@/components/civics/CivicTerm";
import { AiGeneratedBadge } from "@/components/ai/AiGeneratedBadge";
import { AiReceipt } from "@/components/ai/AiReceipt";
import { CitizenActionCallout } from "@/components/civics/CitizenActionCallout";
import { LifecycleProgressBar } from "@/components/civics/LifecycleProgressBar";
import { useCivics } from "@/components/civics/CivicsContext";
import { PropositionStatusBadge } from "@/components/region/PropositionStatusBadge";
import { useDates } from "@/lib/use-dates";

const LAYERS = [
  { n: 1, label: "Quick View" },
  { n: 2, label: "Details" },
  { n: 3, label: "Both Sides" },
  { n: 4, label: "Deep Dive" },
] as const;

function claimKey(
  claim: Pick<PropositionAnalysisClaim, "sourceStart" | "sourceEnd">,
): string {
  return `${claim.sourceStart}-${claim.sourceEnd}`;
}

function claimsForField(
  claims: PropositionAnalysisClaim[] | undefined,
  field: string,
): PropositionAnalysisClaim[] {
  return (claims ?? []).filter((c) => c.field === field);
}

function QuickView({
  proposition,
  citizenAction,
  onNext,
}: {
  readonly proposition: Proposition;
  readonly citizenAction: CitizenAction | null | undefined;
  readonly onNext: () => void;
}) {
  // Prefer the richer AI-generated paragraph. Fall back to the raw
  // scrape `summary` only when it differs from the title — the SOS
  // listing-page scrape often puts identical text in both, and rendering
  // a paragraph that's just the title repeated is worse than nothing.
  const analysis = proposition.analysisSummary?.trim();
  const summary =
    analysis ||
    (proposition.summary?.trim() &&
    proposition.summary.trim() !== proposition.title.trim()
      ? proposition.summary
      : null);

  // Top 3 key provisions give Quick View substantive depth without
  // duplicating Layer 2's full bulleted list. If the analyzer hasn't
  // populated provisions yet we just skip the section.
  const topProvisions = (proposition.keyProvisions ?? []).slice(0, 3);

  return (
    <div className="animate-layer-enter">
      {summary ? (
        <>
          {/* Only the analysis is generated; the fallback is the listing
              page's own text (#1450). */}
          {analysis && (
            <div className="mb-2">
              <AiGeneratedBadge
                kind={proposition.analysisProvenance?.kind ?? "AI"}
              />
            </div>
          )}
          <p className="text-lg text-content-dim leading-relaxed mb-6">
            {summary}
          </p>
        </>
      ) : (
        <p className="text-base italic text-content-dim mb-6">
          AI analysis pending — a plain-language summary will appear here once
          the measure text is processed.
        </p>
      )}

      {topProvisions.length > 0 && (
        <div className="mb-6">
          <p className="text-xs font-bold uppercase tracking-wider text-content-dim mb-2">
            What this would do
          </p>
          <ul className="space-y-2 text-content-dim">
            {topProvisions.map((provision) => (
              <li key={provision} className="flex gap-2 leading-relaxed">
                <span aria-hidden className="text-content-dim mt-0.5">
                  →
                </span>
                <span>{provision}</span>
              </li>
            ))}
          </ul>
          {(proposition.keyProvisions?.length ?? 0) > topProvisions.length && (
            <p className="mt-2 text-sm text-content-dim">
              + {proposition.keyProvisions!.length - topProvisions.length} more
              in Details.
            </p>
          )}
        </div>
      )}

      {proposition.fiscalImpact && (
        <div className="inline-flex items-start gap-3 px-4 py-3 bg-surface-alt rounded-lg text-sm text-content-dim mb-6 max-w-2xl">
          <span className="text-xs font-bold uppercase tracking-wider text-content-dim whitespace-nowrap pt-0.5">
            Fiscal impact
          </span>
          <span className="leading-relaxed">{proposition.fiscalImpact}</span>
        </div>
      )}

      {/* Directly under the analysis it describes — summary, provisions,
          fiscal impact — and before the civics callout, which has its own
          provenance (#1450). */}
      {analysis && (
        <div className="mb-6">
          <AiReceipt provenance={proposition.analysisProvenance} />
        </div>
      )}

      {citizenAction && (
        <div className="mb-6 max-w-2xl">
          <CitizenActionCallout action={citizenAction} />
        </div>
      )}

      <div className="mt-6">
        <LayerButton onClick={onNext}>Learn More</LayerButton>
      </div>
    </div>
  );
}

function LinkedPetitionScans({
  propositionId,
}: {
  readonly propositionId: string;
}) {
  const { formatDate } = useDates();
  const { data, loading } = useQuery<PetitionDocumentsForPropositionData>(
    GET_PETITION_DOCUMENTS_FOR_PROPOSITION,
    { variables: { propositionId } },
  );

  const docs = data?.petitionDocumentsForProposition ?? [];

  return (
    <div className="mb-8">
      <SectionTitle>Community Petition Scans</SectionTitle>
      {loading && (
        <div className="bg-surface-alt rounded-lg p-4 text-center text-sm text-content-dim">
          Loading petition scans...
        </div>
      )}

      {!loading && docs.length === 0 && (
        <div className="bg-surface-alt border border-dashed border-line rounded-lg p-6 text-center">
          <p className="text-sm text-content">
            Petition scans related to this measure will appear here as they are
            scanned.
          </p>
        </div>
      )}

      {!loading && docs.length > 0 && (
        <div className="space-y-3">
          {docs.map((doc) => (
            <div key={doc.id} className="border border-line rounded-lg p-4">
              <p className="text-sm text-content-dim leading-relaxed">
                {doc.summary}
              </p>
              <div className="flex items-center gap-3 mt-2">
                {/* Three link sources since #1074. Without the middle case a
                    retrieval match — made by measured similarity, with no
                    human involved — renders as "User-linked", which is false.
                    Mirrors linkSourceLabel in AnalysisDisplay; the strings are
                    literals here only because this page has no i18n at all
                    (tracked with #1081), and adding it for two strings would
                    be inconsistent with the other ~40 on the page. */}
                <span
                  className={`text-xs px-2 py-0.5 rounded-full ${
                    doc.linkSource === "user_manual"
                      ? "bg-cat-purple-surface text-cat-purple"
                      : "bg-info-surface text-info"
                  }`}
                >
                  {linkSourceLabel(doc.linkSource)}
                </span>
                <span className="text-xs text-content-dim">
                  {formatDate(doc.linkedAt)}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Details({
  proposition,
  propositionId,
  onNavigateToClaim,
  onNext,
}: {
  readonly proposition: Proposition;
  readonly propositionId: string;
  readonly onNavigateToClaim: (claim: PropositionAnalysisClaim) => void;
  readonly onNext: () => void;
}) {
  return (
    <div className="animate-layer-enter">
      <div className="mb-8">
        <SectionTitle>Key Provisions</SectionTitle>
        {proposition.keyProvisions && proposition.keyProvisions.length > 0 ? (
          <ul className="list-disc pl-5 space-y-2 text-content-dim">
            {proposition.keyProvisions.map((provision) => (
              <li key={provision} className="leading-relaxed">
                <span>{provision}</span>
                <ClaimAttribution
                  claims={claimsForField(
                    proposition.analysisClaims,
                    "keyProvisions",
                  )}
                  onNavigateToSource={onNavigateToClaim}
                />
              </li>
            ))}
          </ul>
        ) : (
          <ComingSoon
            title="Analysis pending"
            description={
              proposition.fullText
                ? "AI analysis is being generated from the measure text."
                : "Waiting for the full measure text to be extracted."
            }
          />
        )}
      </div>

      {proposition.fiscalImpact && (
        <div className="mb-8">
          <SectionTitle>Fiscal Impact</SectionTitle>
          <p className="text-content-dim leading-relaxed">
            {proposition.fiscalImpact}
            <ClaimAttribution
              claims={claimsForField(
                proposition.analysisClaims,
                "fiscalImpact",
              )}
              onNavigateToSource={onNavigateToClaim}
            />
          </p>
        </div>
      )}

      {(proposition.yesOutcome || proposition.noOutcome) && (
        <div className="mb-8">
          <SectionTitle>What a Yes / No Vote Means</SectionTitle>
          <YesNoOutcomeCard
            yesOutcome={proposition.yesOutcome}
            noOutcome={proposition.noOutcome}
          />
        </div>
      )}

      {proposition.existingVsProposed &&
        (proposition.existingVsProposed.current ||
          proposition.existingVsProposed.proposed) && (
          <div className="mb-8">
            <SectionTitle>Existing Law vs. This Measure</SectionTitle>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <div className="border-2 border-line rounded-lg p-5">
                <p className="text-xs uppercase tracking-[1.5px] font-extrabold text-content-dim mb-3">
                  Under Existing Law
                </p>
                <p className="text-sm text-content-dim leading-relaxed">
                  {proposition.existingVsProposed.current || "Not specified."}
                  <ClaimAttribution
                    claims={claimsForField(
                      proposition.analysisClaims,
                      "existingCurrent",
                    )}
                    onNavigateToSource={onNavigateToClaim}
                  />
                </p>
              </div>
              <div className="border-2 border-line rounded-lg p-5">
                <p className="text-xs uppercase tracking-[1.5px] font-extrabold text-content-dim mb-3">
                  If This Passes
                </p>
                <p className="text-sm text-content-dim leading-relaxed">
                  {proposition.existingVsProposed.proposed || "Not specified."}
                  <ClaimAttribution
                    claims={claimsForField(
                      proposition.analysisClaims,
                      "existingProposed",
                    )}
                    onNavigateToSource={onNavigateToClaim}
                  />
                </p>
              </div>
            </div>
          </div>
        )}

      <LinkedPetitionScans propositionId={propositionId} />

      <LayerButton onClick={onNext}>See Both Sides</LayerButton>
    </div>
  );
}

function BothSides({
  propositionId,
  onNext,
  onBack,
}: {
  readonly propositionId: string;
  readonly onNext: () => void;
  readonly onBack: () => void;
}) {
  return (
    <div className="animate-layer-enter">
      <PropositionFundingSection propositionId={propositionId} />

      <div className="mb-8">
        <SectionTitle>Best Arguments From Each Side</SectionTitle>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
          <div className="border-2 border-line rounded-lg p-5">
            <h4 className="flex items-center gap-2 text-xs uppercase tracking-[1.5px] font-extrabold mb-4">
              <span className="w-5 h-5 rounded-full bg-info-surface border-2 border-accent" />{" "}
              Arguments For
            </h4>
            <div className="text-sm text-content italic">
              AI-generated arguments coming soon
            </div>
          </div>
          <div className="border-2 border-line rounded-lg p-5">
            <h4 className="flex items-center gap-2 text-xs uppercase tracking-[1.5px] font-extrabold mb-4">
              <span className="w-5 h-5 rounded-full bg-danger-surface border-2 border-danger" />{" "}
              Arguments Against
            </h4>
            <div className="text-sm text-content italic">
              AI-generated arguments coming soon
            </div>
          </div>
        </div>
      </div>

      <div className="mb-8">
        <SectionTitle>Analysis</SectionTitle>
        <ComingSoon
          title="Economic & Policy Analysis"
          description="AI-powered analysis of economic and policy implications coming soon"
        />
      </div>

      <div className="flex items-center gap-3">
        <LayerButton onClick={onNext}>Full Details & Sources</LayerButton>
        <LayerButton onClick={onBack} variant="secondary">
          Back to Summary
        </LayerButton>
      </div>
    </div>
  );
}

function DeepDive({
  proposition,
  focusedClaimKey,
  onBack,
}: {
  readonly proposition: Proposition;
  readonly focusedClaimKey?: string;
  readonly onBack: () => void;
}) {
  return (
    <div className="animate-layer-enter">
      <div className="bg-surface-alt rounded-lg border-l-4 border-content p-6 mb-8">
        <h3 className="text-sm uppercase tracking-[1.5px] font-bold text-content mb-4">
          Full Documentation
        </h3>
        <ul className="space-y-3">
          {proposition.sourceUrl && (
            <li>
              <a
                href={proposition.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-info font-semibold text-sm hover:underline"
              >
                &rarr; Official Source (PDF)
              </a>
            </li>
          )}
          <li className="text-sm text-content-dim">
            &rarr; Legislative Analyst&apos;s Office Analysis (coming soon)
          </li>
          <li className="text-sm text-content-dim">
            &rarr; News Coverage (coming soon)
          </li>
          <li className="text-sm text-content-dim">
            &rarr; Campaign Finance Details (coming soon)
          </li>
        </ul>
      </div>

      {proposition.fullText ? (
        <div className="mb-8">
          <SegmentedFullText
            fullText={proposition.fullText}
            sections={proposition.analysisSections ?? []}
            claims={proposition.analysisClaims ?? []}
            focusedClaimKey={focusedClaimKey}
          />
        </div>
      ) : (
        <div className="mb-8">
          <ComingSoon
            title="Full text pending"
            description="The measure's full text will appear here once it is extracted from the official source."
          />
        </div>
      )}

      <LayerButton onClick={onBack} variant="secondary">
        Back to Summary
      </LayerButton>
    </div>
  );
}

export default function PropositionDetailPage() {
  const { formatDate } = useDates();
  const { t } = useTranslation("region");
  const { id } = useParams<{ id: string }>();
  const [layer, setLayer] = useState(1);
  const [focusedClaimKey, setFocusedClaimKey] = useState<string | undefined>();

  const { data, loading, error } = useQuery<PropositionData, IdVars>(
    GET_PROPOSITION,
    { variables: { id } },
  );

  const proposition = data?.proposition;
  const { civics, measureTypeByCode } = useCivics();

  const electionDate = proposition?.electionDate
    ? formatDate(proposition.electionDate)
    : null;

  // Derive the ordered lifecycle-stage list for this proposition's measure
  // type. Measure-type code is the alpha prefix of externalId ("AB" in
  // "AB1234"). Empty list ⇒ bar suppressed. React Compiler memoizes these
  // derivations automatically — no manual useMemo. See #679.
  const lifecycleStagesById = new Map<string, CivicsLifecycleStage>(
    (civics?.lifecycleStages ?? []).map((s) => [s.id, s]),
  );
  const measureTypeCode =
    proposition?.externalId.replace(/\d+$/, "").trim() ?? "";
  const orderedStageIds =
    measureTypeByCode.get(measureTypeCode)?.lifecycleStageIds ?? [];
  const lifecycleStages: CivicsLifecycleStage[] = orderedStageIds
    .map((id) => lifecycleStagesById.get(id))
    .filter((s): s is CivicsLifecycleStage => s !== undefined);
  const citizenAction: CitizenAction | null | undefined =
    proposition?.lifecycleStageId
      ? lifecycleStagesById.get(proposition.lifecycleStageId)?.citizenAction
      : undefined;

  function handleNavigateToClaim(claim: PropositionAnalysisClaim) {
    setFocusedClaimKey(claimKey(claim));
    setLayer(4);
  }

  return (
    <RegionDetailShell
      loading={loading}
      error={error}
      entity="proposition"
      notFound={!proposition}
      notFoundContent={
        <div className="bg-surface-alt border border-line rounded-lg p-8 text-center">
          <p className="text-content-dim mb-4">Proposition not found.</p>
          <Link
            href="/region/propositions"
            className="text-info hover:text-info-strong hover:underline text-sm font-medium"
          >
            Back to Propositions
          </Link>
        </div>
      }
    >
      {proposition && (
        <div className="max-w-4xl mx-auto px-8 py-12">
          <RegionPageHeader
            segments={[
              {
                label: t("pages.propositions.title"),
                href: "/region/propositions",
              },
            ]}
            title={proposition.externalId}
          />

          {/* Persistent Header */}
          <div className="mb-6">
            <p className="text-xs font-bold uppercase tracking-[1px] text-content-dim mb-2">
              <CivicTerm
                term={proposition.externalId.replace(/\d+$/, "").trim()}
              >
                {proposition.externalId}
              </CivicTerm>
            </p>
            <h1 className="text-2xl font-extrabold text-content leading-tight mb-3">
              {proposition.title}
            </h1>
            <div className="flex flex-wrap items-center gap-3">
              <PropositionStatusBadge status={proposition.status} />
              {electionDate && (
                <span className="text-sm text-content-dim">
                  Election: {electionDate}
                </span>
              )}
            </div>
          </div>

          {/* Lifecycle progress bar — visible across all 4 layers. Renders
              only when civics defines an ordered stage list for this
              measure type. Falls back gracefully to "in-progress" mode
              when currentStageId is null. See #679. */}
          {lifecycleStages.length > 0 && (
            <div className="mb-6">
              <LifecycleProgressBar
                stages={lifecycleStages}
                currentStageId={proposition.lifecycleStageId ?? null}
              />
            </div>
          )}

          {/* Layer Navigation */}
          <LayerNav layers={LAYERS} current={layer} onChange={setLayer} />

          {/* Layer Content */}
          <div className="bg-surface rounded-lg p-8">
            {layer === 1 && (
              <QuickView
                proposition={proposition}
                citizenAction={citizenAction}
                onNext={() => setLayer(2)}
              />
            )}
            {layer === 2 && (
              <Details
                proposition={proposition}
                propositionId={id}
                onNavigateToClaim={handleNavigateToClaim}
                onNext={() => setLayer(3)}
              />
            )}
            {layer === 3 && (
              <BothSides
                propositionId={id}
                onNext={() => setLayer(4)}
                onBack={() => setLayer(1)}
              />
            )}
            {layer === 4 && (
              <DeepDive
                proposition={proposition}
                focusedClaimKey={focusedClaimKey}
                onBack={() => setLayer(1)}
              />
            )}
          </div>

          <AccountPrompt kind="proposition" />
        </div>
      )}
    </RegionDetailShell>
  );
}

/**
 * How a scan came to be linked to this measure.
 *
 * Three sources since #1074, and the middle one is the reason this exists: an
 * `auto_retrieval` link is made by measured similarity with no human involved,
 * so the previous auto_analysis-or-else branch labelled it "User-linked".
 *
 * Mirrors `linkSourceLabel` in AnalysisDisplay. The strings are literals here
 * only because this page has no i18n at all — roughly forty hardcoded strings —
 * and translating two of them would be inconsistent rather than progress. That
 * gap belongs with #1081.
 */
function linkSourceLabel(source: string): string {
  if (source === "auto_retrieval") return "Record-matched";
  if (source === "auto_analysis") return "AI-matched";
  return "User-linked";
}
