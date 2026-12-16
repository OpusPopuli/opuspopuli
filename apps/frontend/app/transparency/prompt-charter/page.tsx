import type { Metadata } from "next";
import Link from "next/link";
import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { PROMPT_SERVICE_REPO_URL } from "@/lib/prompt-record";

export const metadata: Metadata = {
  title: "Prompt Service Charter | Opus Populi",
  description:
    "How Opus Populi designs, manages, and verifies AI prompts for neutrality and completeness.",
};

export default function PromptCharterPage() {
  return (
    <div className="min-h-screen bg-surface-alt flex flex-col">
      <Header />
      <main className="flex-1 max-w-3xl mx-auto px-8 py-12">
        <div className="mb-6">
          <Link
            href="/transparency"
            className="text-sm text-info hover:underline"
          >
            &larr; Back to Transparency
          </Link>
        </div>

        <h1 className="text-3xl font-bold text-content mb-2">
          Prompt Service Charter
        </h1>
        <p className="text-sm text-content-dim mb-8">
          Last updated: December 2026
        </p>

        <div className="space-y-8 text-content">
          <section>
            <h2 className="text-xl font-semibold text-content mb-3">
              1. What Prompts Do
            </h2>
            <p className="mb-3">
              Prompts are structured instructions given to AI models that shape
              how they analyze documents. In Opus Populi, prompts define:
            </p>
            <ul className="list-disc pl-6 space-y-2">
              <li>
                What information to extract from a document (key provisions,
                entities, fiscal impacts).
              </li>
              <li>
                How to structure the output (summary, key points, impact
                analysis).
              </li>
              <li>
                What standards to apply (neutrality, completeness, source
                fidelity).
              </li>
              <li>
                What constraints to enforce (no recommendations, no partisan
                language).
              </li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-content mb-3">
              2. Design Principles
            </h2>
            <p className="mb-4">
              Every prompt in the Opus Populi system is governed by four core
              principles:
            </p>

            <div className="space-y-4">
              <div className="pl-4 border-l-2 border-accent">
                <h3 className="font-semibold text-content">Neutrality</h3>
                <p className="text-sm">
                  Prompts never include partisan language, leading questions, or
                  instructions that could steer the AI toward a particular
                  conclusion. The AI is directed to present facts and
                  implications, not opinions.
                </p>
              </div>

              <div className="pl-4 border-l-2 border-accent">
                <h3 className="font-semibold text-content">Completeness</h3>
                <p className="text-sm">
                  Prompts require the AI to address all substantive provisions
                  in a document, not cherry-pick favorable or unfavorable
                  elements. Data completeness scores are provided so users can
                  see when information is missing.
                </p>
              </div>

              <div className="pl-4 border-l-2 border-accent">
                <h3 className="font-semibold text-content">
                  Source Attribution
                </h3>
                <p className="text-sm">
                  Every claim in an analysis must be traceable to the source
                  document or a disclosed data source. The AI must not introduce
                  information that is not present in or directly derivable from
                  the inputs.
                </p>
              </div>

              <div className="pl-4 border-l-2 border-accent">
                <h3 className="font-semibold text-content">Transparency</h3>
                <p className="text-sm">
                  Prompt versions and cryptographic hashes are published with
                  every analysis result. Users can detect when prompts change
                  and verify consistency across analyses.
                </p>
              </div>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-content mb-3">
              3. How Prompts Are Managed
            </h2>
            <ul className="list-disc pl-6 space-y-2">
              <li>
                Prompt template text is <strong>published</strong>, in the
                separate open-source{" "}
                <a
                  href={PROMPT_SERVICE_REPO_URL}
                  className="text-info hover:underline"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  prompt-service repository
                </a>
                . You can read every prompt the system uses.
              </li>
              <li>
                Every prompt change goes through code review before deployment.
              </li>
              <li>
                Each prompt version is assigned a{" "}
                <strong>semantic version number</strong> (e.g., v2.1.0).
              </li>
              <li>
                A <strong>SHA-256 cryptographic hash</strong> is computed at
                deployment time and embedded in every analysis result.
              </li>
              <li>
                Prompts are served via a centralized prompt service with
                authenticated API access &mdash; individual nodes in a federated
                deployment cannot modify prompts.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-content mb-3">
              4. Verification and Auditability
            </h2>
            <p className="mb-3">We design for auditability at every level:</p>
            <ul className="list-disc pl-6 space-y-2">
              <li>
                Every analysis result includes the <strong>prompt hash</strong>{" "}
                used to generate it. Users can compare hashes across analyses to
                detect prompt changes.
              </li>
              <li>
                The{" "}
                <Link
                  href="/transparency/system-card"
                  className="text-info hover:underline"
                >
                  System Overview
                </Link>{" "}
                changelog documents all prompt version updates.
              </li>
              <li>
                Data sources contributing to each analysis are disclosed with
                freshness indicators so users can assess data quality.
              </li>
              <li>
                Users can report issues with any analysis through the in-app
                reporting mechanism, triggering a review of the relevant prompt.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-content mb-3">
              5. What We Do Not Disclose
            </h2>
            <p className="mb-3">
              The text of every prompt is published in the{" "}
              <a
                href="https://github.com/OpusPopuli/prompt-service"
                className="text-info hover:underline"
                target="_blank"
                rel="noopener noreferrer"
              >
                prompt-service repository
              </a>
              . What we do not publish:
            </p>
            <ul className="list-disc pl-6 space-y-2">
              <li>
                The filled-in prompt behind a passage written for you. The
                template is published; the details from your profile that fill
                it are not.
              </li>
              <li>
                Live experiment assignments &mdash; which share of requests
                receives which prompt version while an experiment is running. An
                experiment&apos;s variant text is not yet in the published
                record, so an output made from one links to a prompt that will
                not resolve.
              </li>
            </ul>
            <p className="mt-3">
              We do not tune prompts per region. What a prompt is told about a
              region, such as its name and how its legislature works, comes from
              the region&apos;s{" "}
              <a
                href="https://github.com/OpusPopuli/opuspopuli-regions"
                className="text-info hover:underline"
                target="_blank"
                rel="noopener noreferrer"
              >
                public configuration
              </a>{" "}
              and the official records we read for it.
            </p>
            <p className="mt-3">
              Every analysis still names the exact prompt version that produced
              it, so you can check any output against the published text.
            </p>
          </section>

          <section className="pt-4 border-t border-line">
            <p className="text-sm text-content-dim">
              See also:{" "}
              <Link
                href="/transparency/system-card"
                className="text-info hover:underline"
              >
                AI System Overview
              </Link>
              {" \u00B7 "}
              <Link
                href="/transparency/ai-commitments"
                className="text-info hover:underline"
              >
                AI Commitments
              </Link>
            </p>
          </section>
        </div>
      </main>
      <Footer />
    </div>
  );
}
