import { Inject, Injectable, Logger } from '@nestjs/common';
import { DbService } from '@opuspopuli/relationaldb-provider';
import type { ILLMProvider } from '@opuspopuli/llm-provider';
import {
  PromptClientService,
  type BillRelevanceExplanationParams,
  type PropositionRelevanceExplanationParams,
  type RepresentativeRelevanceExplanationParams,
  type CommitteeRelevanceExplanationParams,
  type PromptServiceResponse,
} from '@opuspopuli/prompt-client';
import type { PersonalizationInputDto } from './dto/personalization-input.dto';
import { PersonalizedFeedService } from './personalized-feed.service';
import { ExplanationValidatorService } from './explanation-validator.service';
import { CostBudgetService } from './cost-budget.service';
import { coerceAiSummary, toTrueFlagNames } from './personalized-feed.utils';
import { modelDigestOf } from './explanation-provenance';

/**
 * One legislative-committee candidate for the committee rerank. The
 * `membersOnUserSlate` field is the privacy contract: callers MUST pass
 * the intersection of committee members and the user's resolved rep slate
 * (empty array when none overlap). The prompt-service treats this list as
 * the strongest anchor ("your rep serves on it") and CANNOT validate the
 * claim — see CommitteeRelevanceExplanationParams docblock in
 * @opuspopuli/prompt-client + prompt-service#81 + opuspopuli#836.
 */
export interface CommitteeRerankCandidate {
  readonly legislativeCommitteeId: string;
  readonly membersOnUserSlate: ReadonlyArray<string>;
}

/**
 * Default cache TTL (planning-doc cadence: weekly review). The nightly
 * batch (cron, follow-up subtask) will recompute well before this.
 */
const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How long an EMPTY relevance result stays cached before we try again.
 *
 * A generation that produced nothing must not be cached as though it
 * succeeded. When prompt-service went missing from a deploy, every generation
 * came back empty and was written with the full 7-day TTL — 484 empty rows
 * against one with content. Nothing errored, the cache looked fresh and valid,
 * and the briefing simply rendered zero items for what would have been a week.
 * The service outage lasted minutes; the damage was scheduled to last until
 * the rows expired.
 *
 * Short enough that recovery is automatic once the cause is fixed, long enough
 * that a persistent outage is not retried on every request.
 */
const FAILED_TTL_MS = 30 * 60 * 1000;

/**
 * Pick the cache expiry for a result: the normal TTL when there is an
 * explanation, a short retry window when there is not.
 */
export function expiryFor(explanation: string | null, expiresAt: Date): Date {
  return explanation ? expiresAt : new Date(Date.now() + FAILED_TTL_MS);
}

/**
 * Hard cap on bills re-ranked per user per call — keeps LLM spend
 * bounded even before the per-user token-budget service in Subtask 4.
 */
const DEFAULT_CANDIDATE_LIMIT = 20;

/**
 * Shape of the Bill row the rerank loop needs. Selected verbatim from
 * the batch `findMany` so the runtime + compile-time shapes match.
 */
interface CandidateBill {
  id: string;
  regionId: string;
  billNumber: string;
  sessionYear: string;
  title: string;
  aiSummary: unknown;
}

/**
 * Mutable counters threaded through the per-candidate iterations.
 * Outer `rerankForUser` allocates one and reads it into RerankSummary
 * after the loop completes.
 */
interface RerankCounters {
  writesWith: number;
  writesWithout: number;
  writesSkipped: number;
  /** Candidates skipped because a fresh explanation was already cached. */
  skippedFresh: number;
  llmFailures: number;
  validatorRejections: number;
  totalTokens: number;
  budgetExhausted: boolean;
}

export interface RerankSummary {
  readonly userId: string;
  readonly candidatesConsidered: number;
  /**
   * Candidates that already had a fresh explanation and cost nothing.
   *
   * Surfaced because it is the measure of whether caching is working: a run
   * reporting 85 considered / 85 skipped did no inference at all, which is
   * the intended steady state between TTL expiries.
   */
  readonly skippedFresh: number;
  readonly cacheWritesWithExplanation: number;
  readonly cacheWritesWithoutExplanation: number;
  readonly llmFailures: number;
  readonly validatorRejections: number;
  /** True if the per-user daily token cap stopped this run early. */
  readonly budgetExhausted: boolean;
  readonly totalTokens: number;
}

/**
 * LLM-driven re-rank for the personalized bill feed (#745).
 *
 * For each of the user's top candidates (from the embedding-based v1
 * ranker in `PersonalizedFeedService`), this calls:
 *   1. `PromptClientService.getBillRelevanceExplanationPrompt` — render
 *      the user-specific `bill-relevance-explanation` prompt
 *      (cross-repo contract with prompt-service #72).
 *   2. `ILLMProvider.generate(promptText)` — call the configured LLM
 *      (Ollama in the default dev stack).
 *   3. Parse the LLM's JSON output. If it returns `{ skip: true }`,
 *      a malformed body, or the call fails, we still write the cache
 *      row with `relevanceExplanation: null` so the resolver can serve
 *      the embedding-only rank without re-asking the LLM until the
 *      cache expires. The frontend's `WhyThisPanel` already falls back
 *      to the heuristic axis explanation when the field is null (#744).
 *
 * Constraint validation (planning doc §5.3 — banned-phrase list, word
 * count, protected-class inference) and per-user token-budget capping
 * are Subtask 4 follow-ups; their hooks are documented inline below.
 */
@Injectable()
export class LlmRerankService {
  private readonly logger = new Logger(LlmRerankService.name);

  constructor(
    private readonly db: DbService,
    private readonly feed: PersonalizedFeedService,
    private readonly promptClient: PromptClientService,
    private readonly validator: ExplanationValidatorService,
    private readonly budget: CostBudgetService,
    @Inject('LLM_ANALYSIS_PROVIDER') private readonly llm: ILLMProvider,
  ) {}

  /**
   * Bill-relevance rerank — the original #745 flow. Aliased as
   * `rerankBillsForUser` from opuspopuli#836's multi-entity worker
   * dispatcher so the four entity-type rerank methods read symmetrically.
   * Existing callers using `rerankForUser` keep working.
   */
  async rerankBillsForUser(
    userId: string,
    input: PersonalizationInputDto,
    options: {
      candidateLimit?: number;
      ttlMs?: number;
      forceRegenerate?: boolean;
    } = {},
  ): Promise<RerankSummary> {
    return this.rerankForUser(userId, input, options);
  }

  async rerankForUser(
    userId: string,
    input: PersonalizationInputDto,
    options: {
      candidateLimit?: number;
      ttlMs?: number;
      forceRegenerate?: boolean;
    } = {},
  ): Promise<RerankSummary> {
    const limit = options.candidateLimit ?? DEFAULT_CANDIDATE_LIMIT;
    const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    const expiresAt = new Date(Date.now() + ttlMs);

    const candidates = await this.feed.getFeedForUser(userId, input, limit);

    // Batch-fetch every candidate bill in one round-trip (was N+1 per
    // user before). The map carries the rows the per-candidate body
    // needs; absence ⇒ bill was hard-deleted between rank and rerank
    // and we skip that candidate entirely (FK on bill_relevance_cache
    // would otherwise reject the upsert and abort the whole batch).
    const billIds = candidates.map((c) => c.billId);
    const bills = await this.db.bill.findMany({
      where: { id: { in: billIds } },
      select: {
        id: true,
        regionId: true,
        billNumber: true,
        sessionYear: true,
        title: true,
        aiSummary: true,
      },
    });
    const billById = new Map(bills.map((b) => [b.id, b]));

    const counters: RerankCounters = {
      writesWith: 0,
      writesWithout: 0,
      writesSkipped: 0,
      skippedFresh: 0,
      llmFailures: 0,
      validatorRejections: 0,
      totalTokens: 0,
      budgetExhausted: false,
    };
    const trueFlags = toTrueFlagNames(input.flags);

    // A MANUAL trigger means "re-rank me now" — the user may have just
    // changed their profile, and serving week-old cache to an explicit
    // request would make the button a no-op. Only unforced (cron) runs skip.
    const freshBillIds = options.forceRegenerate
      ? new Set<string>()
      : await this.freshlyCached(
          this.db.billRelevanceCache,
          userId,
          'billId',
          candidates.map((c) => c.billId),
        );

    for (const candidate of candidates) {
      // Already explained and still fresh: nothing to regenerate. This is the
      // difference between paying once a week and paying every night.
      if (freshBillIds.has(candidate.billId)) {
        counters.skippedFresh++;
        continue;
      }
      await this.processSingleCandidate({
        userId,
        candidate,
        bill: billById.get(candidate.billId),
        input,
        trueFlags,
        expiresAt,
        counters,
      });
    }

    const summary: RerankSummary = {
      userId,
      candidatesConsidered: candidates.length,
      skippedFresh: counters.skippedFresh,
      cacheWritesWithExplanation: counters.writesWith,
      cacheWritesWithoutExplanation: counters.writesWithout,
      llmFailures: counters.llmFailures,
      validatorRejections: counters.validatorRejections,
      budgetExhausted: counters.budgetExhausted,
      totalTokens: counters.totalTokens,
    };

    this.logger.log(
      {
        event: 'llm_rerank_user',
        ...summary,
        skippedMissingBills: counters.writesSkipped,
      },
      `LLM rerank for ${userId}: ${counters.writesWith}/${candidates.length} explained, ${counters.writesWithout} cache-only, ${counters.writesSkipped} skipped (missing bill), ${counters.llmFailures} failures, ${counters.validatorRejections} validator-rejected, ${counters.totalTokens} tokens${counters.budgetExhausted ? ' (budget hit)' : ''}`,
    );

    return summary;
  }

  /**
   * One iteration of the rerank loop. Encapsulates the budget check →
   * LLM call → validator → cache upsert sequence so the outer loop
   * stays under the cognitive-complexity gate. Mutates `counters` in
   * place; returns void.
   *
   * Skips the cache upsert entirely when the candidate's bill row is
   * missing (hard-deleted between embedding rank and rerank write).
   * The FK on `bill_relevance_cache.bill_id` would otherwise reject
   * with P2003 and abort the whole batch.
   */
  private async processSingleCandidate(args: {
    userId: string;
    candidate: { billId: string; relevanceScore: number };
    bill: CandidateBill | undefined;
    input: PersonalizationInputDto;
    trueFlags: string[];
    expiresAt: Date;
    counters: RerankCounters;
  }): Promise<void> {
    const { userId, candidate, bill, input, trueFlags, expiresAt, counters } =
      args;

    if (!bill) {
      counters.writesSkipped++;
      this.logger.debug(
        { event: 'llm_rerank_bill_missing', userId, billId: candidate.billId },
        `Skipping cache upsert — bill ${candidate.billId} not found (hard-deleted?)`,
      );
      return;
    }

    if (
      !counters.budgetExhausted &&
      !(await this.budget.withinBudget(userId))
    ) {
      counters.budgetExhausted = true;
    }

    const llmResult = counters.budgetExhausted
      ? this.emptyResult()
      : await this.tryGenerateExplanation(userId, bill, input);

    if (llmResult.failed) counters.llmFailures++;
    counters.totalTokens += llmResult.tokensUsed;

    let acceptedExplanation = llmResult.explanation;
    if (acceptedExplanation) {
      const result = this.validator.validate(acceptedExplanation, {
        userRankingFlags: trueFlags,
      });
      if (!result.valid) {
        counters.validatorRejections++;
        acceptedExplanation = null;
      }
    }

    await this.db.billRelevanceCache.upsert({
      where: { userId_billId: { userId, billId: candidate.billId } },
      create: {
        userId,
        billId: candidate.billId,
        relevanceScore: candidate.relevanceScore,
        relevanceExplanation: acceptedExplanation,
        templateHash: llmResult.templateHash,
        ...this.provenanceFor(llmResult),
        tokensIn: llmResult.tokensIn,
        tokensOut: llmResult.tokensOut,
        expiresAt: expiryFor(acceptedExplanation, expiresAt),
      },
      // A run that produced NOTHING must not destroy what a previous run
      // produced. Budget exhaustion, an LLM failure, or a model skip all
      // yield an empty result for every candidate — and the unconditional
      // update here overwrote good explanations with empty rows. One
      // budget-exhausted manual rerank wiped all 205 of a user's committee
      // and representative explanations in production. On an empty result the
      // update refreshes only the embedding score; the explanation, its
      // telemetry and its expiry stay exactly as they were.
      update: acceptedExplanation
        ? {
            relevanceScore: candidate.relevanceScore,
            relevanceExplanation: acceptedExplanation,
            templateHash: llmResult.templateHash,
            ...this.provenanceFor(llmResult),
            tokensIn: llmResult.tokensIn,
            tokensOut: llmResult.tokensOut,
            computedAt: new Date(),
            expiresAt: expiryFor(acceptedExplanation, expiresAt),
          }
        : { relevanceScore: candidate.relevanceScore },
    });

    if (acceptedExplanation) counters.writesWith++;
    else counters.writesWithout++;
  }

  /**
   * Per-bill LLM call with full error containment. Never throws — the
   * caller writes a cache row either way so the feed serves even when
   * every LLM call in a batch fails (the no-explanation fallback
   * required by the AC). Failures surface in the returned summary +
   * structured log lines for observability.
   *
   * Takes the bill row by value (already fetched in the batch lookup)
   * so this method is pure relative to the DB.
   */
  private async tryGenerateExplanation(
    userId: string,
    bill: CandidateBill,
    input: PersonalizationInputDto,
  ): Promise<{
    explanation: string | null;
    templateHash: string | null;
    promptVersion: string | null;
    llmDigest: string | null;
    variantId: string | null;
    tokensIn: number | null;
    tokensOut: number | null;
    tokensUsed: number;
    failed: boolean;
  }> {
    if (!bill.aiSummary) {
      return this.emptyResult();
    }

    try {
      const params = this.buildParams(bill, input);
      const { promptText, promptHash, promptVersion, variantName } =
        await this.promptClient.getBillRelevanceExplanationPrompt(params);
      const llmResponse = await this.llm.generate(promptText);

      const parsed = this.parseLlmOutput(llmResponse.text);
      // Token telemetry. The provider now reports prompt and completion
      // counts separately (Ollama always did; it was simply not read), so
      // both are recorded. Input matters more than output for cost: these
      // prompts carry a bill summary and the user's signal profile, and run
      // an order of magnitude larger than the sentence that comes back.
      //
      // Falls back to the old shape when a provider reports only a total, so
      // a provider without the split degrades to what we had rather than
      // recording zeros.
      const tokensOut = llmResponse.tokensOut ?? llmResponse.tokensUsed ?? 0;
      const tokensIn = llmResponse.tokensIn ?? null;
      const tokensUsed = llmResponse.tokensUsed ?? tokensOut;

      return {
        explanation: parsed.explanation,
        templateHash: promptHash,
        promptVersion,
        llmDigest: await this.modelDigest(),
        variantId: variantName ?? null,
        tokensIn,
        tokensOut,
        tokensUsed,
        failed: false,
      };
    } catch (err) {
      this.logger.warn(
        {
          event: 'llm_rerank_bill_failed',
          userId,
          billId: bill.id,
          error: (err as Error).message,
        },
        `LLM rerank failed for ${userId}/${bill.id} — caching embedding-only score`,
      );
      return { ...this.emptyResult(), failed: true };
    }
  }

  /**
   * Map the stored Bill row + already-resolved user input onto the
   * `BillRelevanceExplanationParams` shape the prompt-client expects.
   * Documented cross-service shortcut (see PersonalizedFeedService) —
   * the bill's structured summary is read directly from the shared DB
   * rather than via federation; #761 removes this step.
   */
  private buildParams(
    bill: CandidateBill,
    input: PersonalizationInputDto,
  ): BillRelevanceExplanationParams {
    // Runtime-validate the Json column before reading fields — a malformed
    // entry (array, scalar, null) would otherwise silently produce undefined
    // strings/arrays downstream and trickle into the prompt as empty text.
    const summary = coerceAiSummary(bill.aiSummary);

    return {
      regionId: bill.regionId,
      billNumber: bill.billNumber,
      sessionYear: bill.sessionYear,
      title: bill.title,
      plainEnglishSummary: summary.plainEnglishSummary ?? '',
      topics: summary.topics ?? [],
      whoItAffects: summary.whoItAffects ?? [],
      fiscalImpactLevel: this.coerceFiscalLevel(summary.fiscalImpact?.level),
      fiscalImpactSummary: summary.fiscalImpact?.summary,
      stakeholderImpact: summary.stakeholderImpact,
      userInterestTags: input.interestTags,
      userRankingFlags: toTrueFlagNames(input.flags),
    };
  }

  private coerceFiscalLevel(
    value: string | undefined,
  ): 'none' | 'low' | 'medium' | 'high' | undefined {
    if (
      value === 'none' ||
      value === 'low' ||
      value === 'medium' ||
      value === 'high'
    ) {
      return value;
    }
    return undefined;
  }

  /**
   * Parse the LLM's JSON output. Accepts either the explanation shape
   * `{ explanation, citedSection?, citedSignals? }` or the skip shape
   * `{ skip: true, reason }`. Anything else → null explanation (the
   * cache row still gets written, just without the personalized line).
   */
  private parseLlmOutput(raw: string): { explanation: string | null } {
    const trimmed = raw.trim();
    try {
      const parsed = JSON.parse(trimmed) as
        | { explanation?: unknown; skip?: unknown }
        | undefined;
      if (
        parsed &&
        typeof parsed.explanation === 'string' &&
        parsed.explanation.length > 0
      ) {
        return { explanation: parsed.explanation };
      }
      // `{ skip: true }` is an expected outcome — the LLM declined to
      // produce a defensible narrative under the §5.3 constraints.
      return { explanation: null };
    } catch {
      this.logger.debug('LLM output was not valid JSON; dropping explanation');
      return { explanation: null };
    }
  }

  /**
   * Ids that already have a usable, unexpired explanation cached.
   *
   * Nothing checked this before, so the nightly cron regenerated every
   * explanation for every user every night — while writing a 7-day TTL. The
   * cache was read on the request path and ignored on the write path, so it
   * saved reads and nothing else, and we paid roughly seven times over.
   *
   * Two conditions, both necessary:
   *  - `expiresAt > now()` — stale entries must regenerate, that is the point
   *    of a TTL.
   *  - a non-empty explanation — a row cached from a FAILED generation gets a
   *    short retry TTL by design (see the empty-result handling), and must not
   *    be mistaken for a good answer. Skipping those would make a
   *    prompt-service outage self-perpetuating: nothing generated, nothing
   *    retried.
   *
   * Loosely typed on the delegate because the four caches are distinct Prisma
   * models differing only in the id column; four typed copies of this would
   * be the same code four times.
   */
  private async freshlyCached(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delegate: { findMany: (args: any) => Promise<any[]> },
    userId: string,
    idField: string,
    ids: readonly string[],
  ): Promise<Set<string>> {
    if (ids.length === 0) return new Set();

    const rows = await delegate.findMany({
      where: {
        userId,
        [idField]: { in: [...ids] },
        expiresAt: { gt: new Date() },
      },
      select: { [idField]: true, relevanceExplanation: true },
    });

    return new Set(
      rows
        .filter((r) => String(r.relevanceExplanation ?? '').trim().length > 0)
        .map((r) => String(r[idField])),
    );
  }

  /**
   * Provenance for a cache row (#1149, #1586).
   *
   * Tied to `templateHash` on purpose: that value is null exactly when no
   * generation happened (budget exhausted, LLM failure, model skip), and
   * stamping a model onto a row nothing produced would be false attribution
   * — the opposite of what these columns exist for. Null here means
   * "unattributable", which for pre-#1149 rows is simply true.
   */
  private provenanceFor(result: {
    templateHash: string | null;
    promptVersion: string | null;
    llmDigest: string | null;
    variantId: string | null;
  }): {
    llmProvider: string | null;
    llmModel: string | null;
    promptVersion: string | null;
    llmDigest: string | null;
    variantId: string | null;
  } {
    return result.templateHash === null
      ? {
          llmProvider: null,
          llmModel: null,
          promptVersion: null,
          llmDigest: null,
          variantId: null,
        }
      : {
          llmProvider: this.llm.getName(),
          llmModel: this.llm.getModelName(),
          promptVersion: result.promptVersion,
          llmDigest: result.llmDigest,
          // The experiment variant that chose the prompt (#1649), so an A/B
          // run's explanations can be split by variant.
          variantId: result.variantId,
        };
  }

  /**
   * The exact model build, for the receipt (#1586). The provider caches it
   * for the process, so this costs one lookup per worker, not per row; a tag
   * re-pulled under a running worker keeps the old digest until a restart,
   * as every other generator's provenance does (ollama.provider). Null
   * when it cannot be resolved: the receipt then says "Not recorded", which
   * is true, rather than naming a build nobody checked.
   */
  private modelDigest(): Promise<string | null> {
    return modelDigestOf(this.llm);
  }

  private emptyResult() {
    return {
      explanation: null,
      templateHash: null,
      promptVersion: null,
      llmDigest: null,
      variantId: null,
      tokensIn: null,
      tokensOut: null,
      tokensUsed: 0,
      failed: false,
    };
  }

  // ===========================================================================
  // MULTI-ENTITY RERANK (opuspopuli#836) — proposition / representative /
  // legislative-committee variants. Same control flow as bills (budget →
  // prompt → LLM → parse → validate → cache upsert), with entity-specific
  // candidate fetching and params builders. The validator + parser +
  // budget service are shared across all four entity types.
  //
  // Each method accepts pre-resolved candidate IDs (or candidate descriptors
  // for committees, which carry the membersOnUserSlate contract). The worker
  // scheduler (opuspopuli#836 / S4) is responsible for candidate selection
  // and the rep-slate intersect. This separation keeps the rerank service
  // testable in isolation and lets the candidate-selection logic evolve
  // independently.
  // ===========================================================================

  async rerankPropositionsForUser(
    userId: string,
    input: PersonalizationInputDto,
    propositionIds: ReadonlyArray<string>,
    options: { ttlMs?: number; forceRegenerate?: boolean } = {},
  ): Promise<RerankSummary> {
    const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    const expiresAt = new Date(Date.now() + ttlMs);

    const propositions = await this.db.proposition.findMany({
      where: { id: { in: [...propositionIds] }, deletedAt: null },
      select: {
        id: true,
        externalId: true,
        title: true,
        electionDate: true,
        analysisSummary: true,
        fiscalImpact: true,
        yesOutcome: true,
        noOutcome: true,
        // The region that ingested it (#1561): a county's measure is the
        // county's, and the prompt is told so.
        regionPluginName: true,
      },
    });
    const propById = new Map(propositions.map((p) => [p.id, p]));

    const counters: RerankCounters = {
      writesWith: 0,
      writesWithout: 0,
      writesSkipped: 0,
      skippedFresh: 0,
      llmFailures: 0,
      validatorRejections: 0,
      totalTokens: 0,
      budgetExhausted: false,
    };
    const trueFlags = toTrueFlagNames(input.flags);

    // A MANUAL trigger means "re-rank me now" — the user may have just
    // changed their profile, and serving week-old cache to an explicit
    // request would make the button a no-op. Only unforced (cron) runs skip.
    const freshPropositionIds = options.forceRegenerate
      ? new Set<string>()
      : await this.freshlyCached(
          this.db.propositionRelevanceCache,
          userId,
          'propositionId',
          [...propositionIds],
        );

    for (const propositionId of propositionIds) {
      // Already explained and still fresh: nothing to regenerate. This is the
      // difference between paying once a week and paying every night.
      if (freshPropositionIds.has(propositionId)) {
        counters.skippedFresh++;
        continue;
      }
      await this.processProposition({
        userId,
        propositionId,
        proposition: propById.get(propositionId),
        input,
        trueFlags,
        expiresAt,
        counters,
      });
    }

    return this.summarize(
      userId,
      propositionIds.length,
      counters,
      'proposition',
    );
  }

  async rerankRepresentativesForUser(
    userId: string,
    input: PersonalizationInputDto,
    representativeIds: ReadonlyArray<string>,
    options: { ttlMs?: number; forceRegenerate?: boolean } = {},
  ): Promise<RerankSummary> {
    const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    const expiresAt = new Date(Date.now() + ttlMs);

    const representatives = await this.db.representative.findMany({
      where: { id: { in: [...representativeIds] }, deletedAt: null },
      select: {
        id: true,
        regionId: true,
        name: true,
        chamber: true,
        district: true,
        party: true,
        bio: true,
        committeesSummary: true,
        committees: true,
        activitySummary: true,
      },
    });
    const repById = new Map(representatives.map((r) => [r.id, r]));

    const counters: RerankCounters = {
      writesWith: 0,
      writesWithout: 0,
      writesSkipped: 0,
      skippedFresh: 0,
      llmFailures: 0,
      validatorRejections: 0,
      totalTokens: 0,
      budgetExhausted: false,
    };
    const trueFlags = toTrueFlagNames(input.flags);

    // A MANUAL trigger means "re-rank me now" — the user may have just
    // changed their profile, and serving week-old cache to an explicit
    // request would make the button a no-op. Only unforced (cron) runs skip.
    const freshRepresentativeIds = options.forceRegenerate
      ? new Set<string>()
      : await this.freshlyCached(
          this.db.representativeRelevanceCache,
          userId,
          'representativeId',
          [...representativeIds],
        );

    for (const representativeId of representativeIds) {
      // Already explained and still fresh: nothing to regenerate. This is the
      // difference between paying once a week and paying every night.
      if (freshRepresentativeIds.has(representativeId)) {
        counters.skippedFresh++;
        continue;
      }
      await this.processRepresentative({
        userId,
        representativeId,
        representative: repById.get(representativeId),
        input,
        trueFlags,
        expiresAt,
        counters,
      });
    }

    return this.summarize(
      userId,
      representativeIds.length,
      counters,
      'representative',
    );
  }

  /**
   * Committee rerank — the privacy-critical case. The `membersOnUserSlate`
   * field on each candidate is the contract: callers MUST pass the
   * intersection of committee members and the user's resolved rep slate
   * (empty array when none overlap). NEVER pass reps not on the slate;
   * the prompt-service cannot validate the claim and the LLM will
   * fabricate a verifiable-sounding but wrong "your rep serves on it"
   * sentence. See opuspopuli#836's acceptance criteria + prompt-service#81.
   */
  async rerankCommitteesForUser(
    userId: string,
    input: PersonalizationInputDto,
    candidates: ReadonlyArray<CommitteeRerankCandidate>,
    options: { ttlMs?: number; forceRegenerate?: boolean } = {},
  ): Promise<RerankSummary> {
    const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    const expiresAt = new Date(Date.now() + ttlMs);

    const committeeIds = candidates.map((c) => c.legislativeCommitteeId);
    const committees = await this.db.legislativeCommittee.findMany({
      where: { id: { in: committeeIds }, deletedAt: null },
      select: {
        id: true,
        name: true,
        chamber: true,
        description: true,
        activitySummary: true,
        // A committee has no region column; its members do (#1561). One
        // seat is enough: a committee sits in one legislature.
        assignments: {
          take: 1,
          select: { representative: { select: { regionId: true } } },
        },
      },
    });
    const committeeById = new Map(
      committees.map(({ assignments, ...c }) => [
        c.id,
        { ...c, regionId: assignments[0]?.representative.regionId ?? null },
      ]),
    );

    const counters: RerankCounters = {
      writesWith: 0,
      writesWithout: 0,
      writesSkipped: 0,
      skippedFresh: 0,
      llmFailures: 0,
      validatorRejections: 0,
      totalTokens: 0,
      budgetExhausted: false,
    };
    const trueFlags = toTrueFlagNames(input.flags);

    // A MANUAL trigger means "re-rank me now" — the user may have just
    // changed their profile, and serving week-old cache to an explicit
    // request would make the button a no-op. Only unforced (cron) runs skip.
    const freshCommitteeIds = options.forceRegenerate
      ? new Set<string>()
      : await this.freshlyCached(
          this.db.committeeRelevanceCache,
          userId,
          'legislativeCommitteeId',
          committeeIds,
        );

    for (const candidate of candidates) {
      // Already explained and still fresh: nothing to regenerate. This is the
      // difference between paying once a week and paying every night.
      if (freshCommitteeIds.has(candidate.legislativeCommitteeId)) {
        counters.skippedFresh++;
        continue;
      }
      await this.processCommittee({
        userId,
        candidate,
        committee: committeeById.get(candidate.legislativeCommitteeId),
        input,
        trueFlags,
        expiresAt,
        counters,
      });
    }

    return this.summarize(userId, candidates.length, counters, 'committee');
  }

  // ---------- Per-candidate helpers ----------

  private async processProposition(args: {
    userId: string;
    propositionId: string;
    proposition:
      | {
          id: string;
          externalId: string;
          title: string;
          electionDate: Date | null;
          analysisSummary: string | null;
          fiscalImpact: string | null;
          yesOutcome: string | null;
          noOutcome: string | null;
          regionPluginName: string;
        }
      | undefined;
    input: PersonalizationInputDto;
    trueFlags: string[];
    expiresAt: Date;
    counters: RerankCounters;
  }): Promise<void> {
    const {
      userId,
      propositionId,
      proposition,
      input,
      trueFlags,
      expiresAt,
      counters,
    } = args;

    if (
      !proposition ||
      !proposition.analysisSummary ||
      !proposition.electionDate
    ) {
      counters.writesSkipped++;
      return;
    }

    if (
      !counters.budgetExhausted &&
      !(await this.budget.withinBudget(userId))
    ) {
      counters.budgetExhausted = true;
    }

    const params: PropositionRelevanceExplanationParams = {
      regionId: proposition.regionPluginName,
      propositionNumber: proposition.externalId,
      electionDate: proposition.electionDate.toISOString().slice(0, 10),
      title: proposition.title,
      plainEnglishSummary: proposition.analysisSummary,
      topics: [],
      whoItAffects: [],
      fiscalImpactSummary: proposition.fiscalImpact ?? undefined,
      stakeholderImpact: proposition.yesOutcome ?? undefined,
      userInterestTags: input.interestTags,
      userRankingFlags: trueFlags,
    };

    const result = counters.budgetExhausted
      ? this.emptyResult()
      : await this.tryGenerateRelevanceExplanation(
          'proposition',
          propositionId,
          userId,
          () =>
            this.promptClient.getPropositionRelevanceExplanationPrompt(params),
        );

    if (result.failed) counters.llmFailures++;
    counters.totalTokens += result.tokensUsed;

    const accepted = this.validateAccepted(
      result.explanation,
      trueFlags,
      counters,
    );

    await this.db.propositionRelevanceCache.upsert({
      where: { userId_propositionId: { userId, propositionId } },
      create: {
        userId,
        propositionId,
        relevanceExplanation: accepted,
        templateHash: result.templateHash,
        ...this.provenanceFor(result),
        tokensIn: result.tokensIn,
        tokensOut: result.tokensOut,
        expiresAt: expiryFor(accepted, expiresAt),
      },
      // Same rule as the bill path: an empty result must not clobber an
      // existing explanation. No score to refresh here, so the update becomes
      // a no-op and the row is left untouched.
      update: accepted
        ? {
            relevanceExplanation: accepted,
            templateHash: result.templateHash,
            ...this.provenanceFor(result),
            tokensIn: result.tokensIn,
            tokensOut: result.tokensOut,
            computedAt: new Date(),
            expiresAt: expiryFor(accepted, expiresAt),
          }
        : {},
    });

    if (accepted) counters.writesWith++;
    else counters.writesWithout++;
  }

  private async processRepresentative(args: {
    userId: string;
    representativeId: string;
    representative:
      | {
          id: string;
          regionId: string;
          name: string;
          chamber: string;
          district: string;
          party: string | null;
          bio: string | null;
          committeesSummary: string | null;
          committees: unknown;
          activitySummary: string | null;
        }
      | undefined;
    input: PersonalizationInputDto;
    trueFlags: string[];
    expiresAt: Date;
    counters: RerankCounters;
  }): Promise<void> {
    const {
      userId,
      representativeId,
      representative,
      input,
      trueFlags,
      expiresAt,
      counters,
    } = args;

    if (!representative) {
      counters.writesSkipped++;
      return;
    }

    if (
      !counters.budgetExhausted &&
      !(await this.budget.withinBudget(userId))
    ) {
      counters.budgetExhausted = true;
    }

    const params: RepresentativeRelevanceExplanationParams = {
      regionId: representative.regionId,
      repName: representative.name,
      officeTitle:
        `${representative.chamber} ${representative.district}`.trim(),
      jurisdiction: this.coerceRepJurisdiction(
        representative.chamber,
        representative.regionId,
      ),
      party: this.coerceParty(representative.party),
      mandateSummary:
        representative.bio ??
        representative.committeesSummary ??
        `Represents ${representative.district} in the ${representative.chamber}.`,
      topicsOfFocus: [],
      committeeMemberships: this.coerceCommitteeNames(
        representative.committees,
      ),
      recentLegislativeAction: representative.activitySummary ?? undefined,
      userInterestTags: input.interestTags,
      userRankingFlags: trueFlags,
    };

    const result = counters.budgetExhausted
      ? this.emptyResult()
      : await this.tryGenerateRelevanceExplanation(
          'representative',
          representativeId,
          userId,
          () =>
            this.promptClient.getRepresentativeRelevanceExplanationPrompt(
              params,
            ),
        );

    if (result.failed) counters.llmFailures++;
    counters.totalTokens += result.tokensUsed;

    const accepted = this.validateAccepted(
      result.explanation,
      trueFlags,
      counters,
    );

    await this.db.representativeRelevanceCache.upsert({
      where: { userId_representativeId: { userId, representativeId } },
      create: {
        userId,
        representativeId,
        relevanceExplanation: accepted,
        templateHash: result.templateHash,
        ...this.provenanceFor(result),
        tokensIn: result.tokensIn,
        tokensOut: result.tokensOut,
        expiresAt: expiryFor(accepted, expiresAt),
      },
      // Same rule as the bill path: an empty result must not clobber an
      // existing explanation. No score to refresh here, so the update becomes
      // a no-op and the row is left untouched.
      update: accepted
        ? {
            relevanceExplanation: accepted,
            templateHash: result.templateHash,
            ...this.provenanceFor(result),
            tokensIn: result.tokensIn,
            tokensOut: result.tokensOut,
            computedAt: new Date(),
            expiresAt: expiryFor(accepted, expiresAt),
          }
        : {},
    });

    if (accepted) counters.writesWith++;
    else counters.writesWithout++;
  }

  private async processCommittee(args: {
    userId: string;
    candidate: CommitteeRerankCandidate;
    committee:
      | {
          id: string;
          name: string;
          chamber: string;
          description: string | null;
          activitySummary: string | null;
          regionId: string | null;
        }
      | undefined;
    input: PersonalizationInputDto;
    trueFlags: string[];
    expiresAt: Date;
    counters: RerankCounters;
  }): Promise<void> {
    const {
      userId,
      candidate,
      committee,
      input,
      trueFlags,
      expiresAt,
      counters,
    } = args;

    // No member, no legislature to name: skipped rather than guessed.
    if (!committee?.regionId) {
      counters.writesSkipped++;
      return;
    }

    if (
      !counters.budgetExhausted &&
      !(await this.budget.withinBudget(userId))
    ) {
      counters.budgetExhausted = true;
    }

    // Privacy contract: pass membersOnUserSlate verbatim from the caller.
    // The caller MUST have intersected this with the user's rep slate; the
    // prompt-service cannot validate. See opuspopuli#836 + prompt-service#81.
    const params: CommitteeRelevanceExplanationParams = {
      regionId: committee.regionId,
      committeeName: committee.name,
      jurisdiction: this.coerceCommitteeJurisdiction(committee.chamber),
      mandateSummary:
        committee.description ??
        committee.activitySummary ??
        `${committee.name} of the ${committee.chamber}.`,
      topics: [],
      membersOnUserSlate: [...candidate.membersOnUserSlate],
      recentBillTopicsTouched: [],
      upcomingHearings: [],
      userInterestTags: input.interestTags,
      userRankingFlags: trueFlags,
    };

    const result = counters.budgetExhausted
      ? this.emptyResult()
      : await this.tryGenerateRelevanceExplanation(
          'committee',
          candidate.legislativeCommitteeId,
          userId,
          () =>
            this.promptClient.getCommitteeRelevanceExplanationPrompt(params),
        );

    if (result.failed) counters.llmFailures++;
    counters.totalTokens += result.tokensUsed;

    const accepted = this.validateAccepted(
      result.explanation,
      trueFlags,
      counters,
    );

    await this.db.committeeRelevanceCache.upsert({
      where: {
        userId_legislativeCommitteeId: {
          userId,
          legislativeCommitteeId: candidate.legislativeCommitteeId,
        },
      },
      create: {
        userId,
        legislativeCommitteeId: candidate.legislativeCommitteeId,
        relevanceExplanation: accepted,
        templateHash: result.templateHash,
        ...this.provenanceFor(result),
        tokensIn: result.tokensIn,
        tokensOut: result.tokensOut,
        expiresAt: expiryFor(accepted, expiresAt),
      },
      // Same rule as the bill path: an empty result must not clobber an
      // existing explanation. No score to refresh here, so the update becomes
      // a no-op and the row is left untouched.
      update: accepted
        ? {
            relevanceExplanation: accepted,
            templateHash: result.templateHash,
            ...this.provenanceFor(result),
            tokensIn: result.tokensIn,
            tokensOut: result.tokensOut,
            computedAt: new Date(),
            expiresAt: expiryFor(accepted, expiresAt),
          }
        : {},
    });

    if (accepted) counters.writesWith++;
    else counters.writesWithout++;
  }

  // ---------- Shared multi-entity helpers ----------

  /**
   * Entity-agnostic LLM-call wrapper. Same try/catch shape as
   * tryGenerateExplanation but accepts a callback that builds the prompt,
   * so the same flow works for proposition / representative / committee.
   */
  private async tryGenerateRelevanceExplanation(
    entityType: string,
    entityId: string,
    userId: string,
    getPrompt: () => Promise<PromptServiceResponse>,
  ): Promise<{
    explanation: string | null;
    templateHash: string | null;
    promptVersion: string | null;
    llmDigest: string | null;
    variantId: string | null;
    tokensIn: number | null;
    tokensOut: number | null;
    tokensUsed: number;
    failed: boolean;
  }> {
    try {
      const { promptText, promptHash, promptVersion, variantName } =
        await getPrompt();
      const llmResponse = await this.llm.generate(promptText);
      const parsed = this.parseLlmOutput(llmResponse.text);
      // Shared by proposition / representative / committee — the bulk of the
      // volume. Same split as the bill path: record input and output
      // separately, falling back to the old total-only shape for a provider
      // that does not report the breakdown.
      const tokensOut = llmResponse.tokensOut ?? llmResponse.tokensUsed ?? 0;
      const tokensIn = llmResponse.tokensIn ?? null;
      const tokensUsed = llmResponse.tokensUsed ?? tokensOut;
      return {
        explanation: parsed.explanation,
        templateHash: promptHash,
        promptVersion,
        llmDigest: await this.modelDigest(),
        variantId: variantName ?? null,
        tokensIn,
        tokensOut,
        tokensUsed,
        failed: false,
      };
    } catch (err) {
      this.logger.warn(
        {
          event: 'llm_rerank_entity_failed',
          userId,
          entityType,
          entityId,
          error: (err as Error).message,
        },
        `LLM rerank failed for ${userId}/${entityType}/${entityId}`,
      );
      return { ...this.emptyResult(), failed: true };
    }
  }

  /** Run the explanation through the shared validator; null on rejection. */
  private validateAccepted(
    explanation: string | null,
    trueFlags: string[],
    counters: RerankCounters,
  ): string | null {
    if (!explanation) return null;
    const result = this.validator.validate(explanation, {
      userRankingFlags: trueFlags,
    });
    if (!result.valid) {
      counters.validatorRejections++;
      return null;
    }
    return explanation;
  }

  /** Build + log the summary at the end of a per-entity rerank run. */
  private summarize(
    userId: string,
    candidatesConsidered: number,
    counters: RerankCounters,
    entityType: string,
  ): RerankSummary {
    const summary: RerankSummary = {
      userId,
      candidatesConsidered,
      skippedFresh: counters.skippedFresh,
      cacheWritesWithExplanation: counters.writesWith,
      cacheWritesWithoutExplanation: counters.writesWithout,
      llmFailures: counters.llmFailures,
      validatorRejections: counters.validatorRejections,
      budgetExhausted: counters.budgetExhausted,
      totalTokens: counters.totalTokens,
    };
    this.logger.log(
      {
        event: 'llm_rerank_entity_user',
        entityType,
        ...summary,
        skippedMissingEntities: counters.writesSkipped,
      },
      `LLM ${entityType} rerank for ${userId}: ${counters.writesWith}/${candidatesConsidered} explained, ${counters.writesWithout} cache-only, ${counters.writesSkipped} skipped, ${counters.llmFailures} failures, ${counters.validatorRejections} validator-rejected, ${counters.totalTokens} tokens${counters.budgetExhausted ? ' (budget hit)' : ''}`,
    );
    return summary;
  }

  // ---------- Coercion helpers ----------

  private coerceRepJurisdiction(
    chamber: string,
    regionId: string,
  ): RepresentativeRelevanceExplanationParams['jurisdiction'] {
    if (regionId === 'federal') return 'federal';
    const c = chamber.toLowerCase();
    if (c.includes('u.s.') || c.includes('us ')) return 'federal';
    if (c.includes('county')) return 'county';
    if (c.includes('city') || c.includes('council')) return 'city';
    return 'state';
  }

  private coerceCommitteeJurisdiction(
    chamber: string,
  ): CommitteeRelevanceExplanationParams['jurisdiction'] {
    const c = chamber.toLowerCase();
    if (c.includes('u.s. house') || c === 'house') return 'us_house';
    if (c.includes('u.s. senate')) return 'us_senate';
    if (c.includes('assembly')) return 'state_assembly';
    if (c === 'senate' || c.includes('state senate')) return 'state_senate';
    if (c.includes('joint')) return 'joint';
    return 'state_other';
  }

  private coerceParty(
    party: string | null,
  ): RepresentativeRelevanceExplanationParams['party'] {
    if (!party) return undefined;
    const p = party.toLowerCase();
    if (p === 'democrat' || p === 'democratic' || p === 'd') return 'democrat';
    if (p === 'republican' || p === 'r') return 'republican';
    if (p === 'independent' || p === 'i') return 'independent';
    if (p === 'nonpartisan' || p === 'np') return 'nonpartisan';
    return undefined;
  }

  /**
   * Coerce the `committees` JSON column (CommitteeAssignment[]) to a
   * flat list of committee names. Defensive against malformed JSON —
   * unparseable entries are dropped rather than crashing the rerank.
   */
  private coerceCommitteeNames(committees: unknown): string[] {
    if (!Array.isArray(committees)) return [];
    return committees
      .map((entry) => {
        if (typeof entry === 'string') return entry;
        if (entry && typeof entry === 'object' && 'name' in entry) {
          const name = (entry as { name?: unknown }).name;
          return typeof name === 'string' ? name : null;
        }
        return null;
      })
      .filter((s): s is string => s !== null && s.length > 0)
      .slice(0, 6);
  }
}
