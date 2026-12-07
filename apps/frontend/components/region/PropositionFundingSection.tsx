"use client";

import { useQuery } from "@apollo/client/react";
import { useTranslation } from "react-i18next";
import {
  GET_PROPOSITION_FUNDING,
  type PropositionFundingData,
  type PropositionIdVars,
  type SidedFunding,
} from "@/lib/graphql/region";
import { formatCurrency } from "@/lib/format";
import { SectionTitle } from "@/components/region/SectionTitle";
import { FinanceDisclaimer } from "@/components/region/FinanceDisclaimer";
import { FundingBasisNote } from "@/components/region/FundingBasisNote";
import { useDates } from "@/lib/use-dates";

/**
 * "Who's Funding This" section for the proposition detail page (Layer 2).
 *
 * Two-column Yes/No layout (`grid-cols-1 sm:grid-cols-2`) using the neutral
 * slate palette so neither side reads as "good" or "bad" — same convention
 * as YesNoOutcomeCard. Each column shows totals, donor/committee counts,
 * top donors, and primary committees with links to their detail pages.
 *
 * Always renders (no `hasAnalysis` gating). When the analyzer has no
 * positions for this measure, both sides show the empty state — clearer
 * than hiding the section, since "no funding yet" is itself information
 * for a voter looking at an early-cycle measure.
 */
export function PropositionFundingSection({
  propositionId,
}: {
  readonly propositionId: string;
}) {
  const { formatDate } = useDates();
  const { data, loading, error } = useQuery<
    PropositionFundingData,
    PropositionIdVars
  >(GET_PROPOSITION_FUNDING, {
    variables: { propositionId },
    fetchPolicy: "cache-and-network",
  });

  if (loading && !data) {
    return (
      <section className="mb-8">
        <SectionTitle>Who&apos;s Funding This</SectionTitle>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
          <FundingSkeleton label="Supporting" />
          <FundingSkeleton label="Opposing" />
        </div>
      </section>
    );
  }

  if (error || !data?.propositionFunding) {
    return (
      <section className="mb-8">
        <SectionTitle>Who&apos;s Funding This</SectionTitle>
        <FundingEmpty />
      </section>
    );
  }

  const funding = data.propositionFunding;
  const hasAnyMoney =
    funding.support.totalRaised > 0 ||
    funding.oppose.totalRaised > 0 ||
    funding.support.totalSpent > 0 ||
    funding.oppose.totalSpent > 0;

  if (!hasAnyMoney) {
    return (
      <section className="mb-8">
        <SectionTitle>Who&apos;s Funding This</SectionTitle>
        <FundingEmpty />
      </section>
    );
  }

  return (
    <section className="mb-8">
      <SectionTitle>Who&apos;s Funding This</SectionTitle>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
        <FundingSideCard label="Supporting" side={funding.support} />
        <FundingSideCard label="Opposing" side={funding.oppose} />
      </div>
      <p className="mt-3 text-sm text-content-dim">
        Reflects CalAccess records as of {formatDate(funding.asOf)}.
      </p>
      <FinanceDisclaimer className="mt-2" />
    </section>
  );
}

/**
 * One column of the funding grid. Renders totals + donor/committee counts
 * up top, then top donors, then primary committees as links.
 */
function FundingSideCard({
  label,
  side,
}: {
  readonly label: string;
  readonly side: SidedFunding;
}) {
  const { t } = useTranslation("civics");
  return (
    <div className="border-2 border-line rounded-lg p-5">
      <p className="text-xs uppercase tracking-[1.5px] font-extrabold text-content-dim mb-3">
        {label}
      </p>

      <p className="text-2xl font-extrabold text-content">
        {formatCurrency(side.totalRaised)}
      </p>
      <p className="text-sm text-content-dim">
        raised by {pluralize(side.committeeCount, "committee")} from{" "}
        {pluralize(side.donorCount, "donor")}
      </p>
      {/*
        The spend figure was fetched and discarded before #991. It has to be
        shown: the basis note below discloses what share of SPENDING has no
        date or payee, and a caveat about a number the reader cannot see is
        not a disclosure.
      */}
      <p className="text-sm text-content-dim mb-4">
        {t("propFinance.spent", { amount: formatCurrency(side.totalSpent) })}
      </p>

      {/*
        `unitemizedBase` is deliberately NOT passed here.
        A proposition side's `totalRaised` is committee contributions PLUS
        independent-expenditure spending counted into "raised" — two different
        populations. `unitemizedAmount` is a Schedule-A residual on committee
        contributions only, so dividing it by that sum would misattribute: a
        side with $0 contributions and $5M of IEs would read "$100,000 of the
        $5,100,000 reported raised (2.0%)" when none of the $5M was raised by
        those committees. Without a base the dollar figure still shows, exact,
        and no share is invented. The representative surface passes a base
        because its totals are pure committee aggregates.
      */}
      <FundingBasisNote
        basis={side.basis}
        totalRaised={side.totalRaised}
        totalSpent={side.totalSpent}
        className="mb-4"
      />

      {side.topDonors.length > 0 && (
        <div className="mb-4">
          <p className="text-xs font-bold uppercase tracking-wider text-content-dim mb-2">
            Top donors
          </p>
          <ul className="space-y-1.5">
            {side.topDonors.map((donor) => (
              <li
                key={donor.donorName}
                className="flex items-baseline justify-between gap-3 text-sm"
              >
                <span className="text-content-dim truncate">
                  {donor.donorName}
                </span>
                <span className="text-content font-semibold whitespace-nowrap">
                  {formatCurrency(donor.totalAmount)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {side.primaryCommittees.length > 0 && (
        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-content-dim mb-2">
            Primary committees
          </p>
          <ul className="space-y-1.5">
            {side.primaryCommittees.map((committee) => (
              <li key={committee.id} className="text-sm text-content-dim">
                {committee.name}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function FundingSkeleton({ label }: { readonly label: string }) {
  return (
    <div className="border-2 border-line rounded-lg p-5 animate-pulse">
      <p className="text-xs uppercase tracking-[1.5px] font-extrabold text-content-dim mb-3">
        {label}
      </p>
      <div className="h-7 w-32 bg-surface-sunk rounded mb-2" />
      <div className="h-3 w-40 bg-surface-alt rounded mb-5" />
      <div className="space-y-2">
        <div className="h-3 bg-surface-alt rounded w-full" />
        <div className="h-3 bg-surface-alt rounded w-5/6" />
        <div className="h-3 bg-surface-alt rounded w-4/6" />
      </div>
    </div>
  );
}

function FundingEmpty() {
  return (
    <div className="bg-surface-alt border border-dashed border-line rounded-lg p-6 text-center">
      <p className="text-sm text-content">
        No campaign-finance filings linked to this measure yet.
      </p>
      <p className="text-sm text-content-dim mt-1">
        Funding data appears once committees file Form 410 declarations or
        report expenditures targeting this measure.
      </p>
    </div>
  );
}

function pluralize(n: number, singular: string): string {
  return n === 1 ? `1 ${singular}` : `${n} ${singular}s`;
}
