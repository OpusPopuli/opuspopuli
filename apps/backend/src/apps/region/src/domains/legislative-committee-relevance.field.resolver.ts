import { Injectable } from '@nestjs/common';
import { Context, Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { DbService } from '@opuspopuli/relationaldb-provider';
import {
  type GqlContext,
  tryReadFederatedUserId,
} from 'src/common/utils/graphql-context';
import {
  LegislativeCommitteeDetailModel,
  LegislativeCommitteeModel,
} from './models/legislative-committee.model';
import {
  AiProvenanceKind,
  AiProvenanceModel,
} from './models/ai-provenance.model';

/**
 * The `committee_relevance_cache` columns the field resolvers read. Twin of
 * the knowledge subgraph's `EXPLANATION_SELECT` (personalized-feed/
 * explanation-provenance.ts), which reads the other three caches; a column
 * added to one must be added to the other.
 */
interface CommitteeExplanationRow {
  relevanceExplanation: string | null;
  templateHash: string | null;
  promptVersion: string | null;
  llmModel: string | null;
  llmDigest: string | null;
  computedAt: Date;
}

/**
 * Shared lookup for both field resolvers below. Reads
 * `committee_relevance_cache(userId, legislativeCommitteeId)` and returns
 * the LLM-written explanation or null. Bundled as a service so the two
 * field resolver classes (one per parent type) can share a single
 * implementation without duplicating bodies — the `@Resolver(() => Type)`
 * decorator binds at compile time and prevents trivial inheritance.
 */
@Injectable()
export class CommitteeRelevanceCacheLookup {
  constructor(private readonly db: DbService) {}

  /**
   * One read per (request, committee): the explanation and its receipt are
   * two fields of the same row, and a briefing asks for both on every
   * committee it lists (#1586). Keyed by the request's context object, so
   * it is dropped with the request.
   */
  private readonly perRequest = new WeakMap<
    object,
    Map<string, Promise<CommitteeExplanationRow | null>>
  >();

  private row(
    userId: string,
    legislativeCommitteeId: string,
  ): Promise<CommitteeExplanationRow | null> {
    return this.db.committeeRelevanceCache.findUnique({
      where: {
        userId_legislativeCommitteeId: {
          userId,
          legislativeCommitteeId,
        },
      },
      select: {
        relevanceExplanation: true,
        templateHash: true,
        promptVersion: true,
        llmModel: true,
        llmDigest: true,
        computedAt: true,
      },
    });
  }

  async lookup(
    userId: string,
    legislativeCommitteeId: string,
  ): Promise<string | null> {
    const cacheRow = await this.row(userId, legislativeCommitteeId);
    return cacheRow?.relevanceExplanation ?? null;
  }

  private rowForRequest(
    context: GqlContext,
    legislativeCommitteeId: string,
  ): Promise<CommitteeExplanationRow | null> {
    const userId = tryReadFederatedUserId(context);
    if (!userId) return Promise.resolve(null);
    let rows = this.perRequest.get(context);
    if (!rows) {
      rows = new Map();
      this.perRequest.set(context, rows);
    }
    let pending = rows.get(legislativeCommitteeId);
    if (!pending) {
      pending = this.row(userId, legislativeCommitteeId);
      rows.set(legislativeCommitteeId, pending);
    }
    return pending;
  }

  /**
   * Federation-safe variant for `@Public()` parent queries: extracts
   * the user id from the request context using the shared
   * `tryReadFederatedUserId` helper (which mirrors AuthGuard's
   * HMAC-then-user-header trust model) and returns `null` when no
   * authenticated user is in scope. The compact + detail field
   * resolvers both delegate here so the per-class body stays a single
   * line — see sonarjs no-identical-functions concerning the prior
   * inline implementations.
   */
  async lookupForRequest(
    context: GqlContext,
    legislativeCommitteeId: string,
  ): Promise<string | null> {
    const cacheRow = await this.rowForRequest(context, legislativeCommitteeId);
    return cacheRow?.relevanceExplanation ?? null;
  }

  /**
   * The explanation's receipt (#1586), or null where there is no
   * explanation to describe. Never names a source document: the
   * explanation is made from our record of the committee and the reader's
   * profile, which the page says in words.
   */
  async provenanceForRequest(
    context: GqlContext,
    legislativeCommitteeId: string,
  ): Promise<AiProvenanceModel | null> {
    const cacheRow = await this.rowForRequest(context, legislativeCommitteeId);
    if (!cacheRow?.relevanceExplanation) return null;
    return {
      kind: AiProvenanceKind.AI,
      promptHash: cacheRow.templateHash ?? undefined,
      promptVersion: cacheRow.promptVersion ?? undefined,
      llmModel: cacheRow.llmModel ?? undefined,
      llmDigest: cacheRow.llmDigest ?? undefined,
      generatedAt: cacheRow.computedAt,
    };
  }
}

/**
 * Field resolver for `LegislativeCommitteeModel.relevanceExplanation`
 * (opuspopuli#836). Reads from `committee_relevance_cache` and returns
 * the LLM-written sentence, or null when the nightly batch hasn't seen
 * this (user, committee) pair yet OR the LLM declined / validator
 * rejected.
 *
 * **Privacy contract enforcement:** the WRITER side
 * (`LlmRerankService.rerankCommitteesForUser`) intersects committee
 * members with the user's resolved rep slate before the LLM call. The
 * read side here trusts whatever the writer cached — by the time a row
 * lands in the cache, the contract has already been enforced upstream.
 * See prompt-service#81 + opuspopuli#836's acceptance criteria.
 *
 * **N+1 note:** one cache lookup per committee per request. Acceptable
 * for briefing surfaces (small lists). DataLoader is a follow-up if a
 * list page surfaces N > 20 committees with this field.
 */
@Resolver(() => LegislativeCommitteeModel)
export class LegislativeCommitteeRelevanceFieldResolver {
  constructor(private readonly cache: CommitteeRelevanceCacheLookup) {}

  @ResolveField('relevanceExplanation', () => String, { nullable: true })
  async resolveRelevanceExplanation(
    @Parent() committee: LegislativeCommitteeModel,
    @Context() context: GqlContext,
  ): Promise<string | null> {
    return this.cache.lookupForRequest(context, committee.id);
  }

  @ResolveField('relevanceExplanationProvenance', () => AiProvenanceModel, {
    nullable: true,
  })
  async resolveRelevanceExplanationProvenance(
    @Parent() committee: LegislativeCommitteeModel,
    @Context() context: GqlContext,
  ): Promise<AiProvenanceModel | null> {
    return this.cache.provenanceForRequest(context, committee.id);
  }
}

/**
 * Field resolver for the detail variant. Delegates to the same shared
 * lookup service as the compact `LegislativeCommitteeRelevanceFieldResolver`.
 */
@Resolver(() => LegislativeCommitteeDetailModel)
export class LegislativeCommitteeDetailRelevanceFieldResolver {
  constructor(private readonly cache: CommitteeRelevanceCacheLookup) {}

  @ResolveField('relevanceExplanation', () => String, { nullable: true })
  async resolveRelevanceExplanation(
    @Parent() committee: LegislativeCommitteeDetailModel,
    @Context() context: GqlContext,
  ): Promise<string | null> {
    return this.cache.lookupForRequest(context, committee.id);
  }

  @ResolveField('relevanceExplanationProvenance', () => AiProvenanceModel, {
    nullable: true,
  })
  async resolveRelevanceExplanationProvenance(
    @Parent() committee: LegislativeCommitteeDetailModel,
    @Context() context: GqlContext,
  ): Promise<AiProvenanceModel | null> {
    return this.cache.provenanceForRequest(context, committee.id);
  }
}
