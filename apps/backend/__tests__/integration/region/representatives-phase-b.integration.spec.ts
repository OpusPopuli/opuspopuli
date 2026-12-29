/**
 * Representatives Phase B against the real `postgres_test` database
 * (`docs/plans/representatives-phase-b.md`).
 *
 * The unit specs drive these paths against a mocked DbService, which cannot
 * see the failures that only a database shows:
 *
 *   - `representatives.source_version_id` — a relation `connect` that the
 *     migration's FK must accept, and `ON DELETE SET NULL` rather than a
 *     cascade that would delete a representative with its archived page
 *   - the vacant-seat decline — `bio_claims` cleared to SQL NULL
 *     (`Prisma.DbNull`, which a mock cannot tell from `JsonNull`) and the
 *     old bio's claims superseded in the `claims` table
 *   - legacy stamping — written through the real column mapping, after
 *     which the real query selects nothing
 *
 * LLM and prompt client are mocked (no Ollama in CI); the DB is real.
 */

import { createHash } from 'node:crypto';
import type { DbService } from '@opuspopuli/relationaldb-provider';
import type { ILLMProvider } from '@opuspopuli/common';
import type { PromptClientService } from '@opuspopuli/prompt-client';
import { BioGeneratorService } from '../../../src/apps/region/src/domains/bio-generator.service';
import { RepresentativesSyncService } from '../../../src/apps/region/src/domains/representatives-sync.service';
import { RegionCacheService } from '../../../src/apps/region/src/domains/region-cache.service';
import { RegionQueryService } from '../../../src/apps/region/src/domains/region-query.service';
import { MemoryCache } from '@opuspopuli/common';
import { cleanDatabase, disconnectDatabase, getDbService } from '../utils';

const PROMPT_HASH = 'phase-b-it-prompt-hash';
const DIGEST = 'phase-b-it-digest';

const promptClient = () =>
  ({
    getPromptHash: jest.fn().mockResolvedValue(PROMPT_HASH),
    getDocumentAnalysisPrompt: jest.fn().mockResolvedValue({
      promptText: 'built prompt',
      promptHash: PROMPT_HASH,
      promptVersion: '1.0.0',
    }),
  }) as unknown as PromptClientService;

const llm = (text: string) =>
  ({
    getModelName: jest.fn().mockReturnValue('it-model'),
    getModelDigest: jest.fn().mockResolvedValue(DIGEST),
    generate: jest.fn().mockResolvedValue({ text }),
  }) as unknown as ILLMProvider & { generate: jest.Mock };

describe('representatives Phase B (real database)', () => {
  let db: DbService;

  beforeAll(async () => {
    db = await getDbService();
  });

  beforeEach(async () => {
    await cleanDatabase();
  });

  afterAll(async () => {
    await cleanDatabase();
    await disconnectDatabase();
  });

  describe('the archived page a rep was extracted from', () => {
    const archive = async () => {
      const content = Buffer.from('<html>Assembly District 4</html>', 'utf8');
      return db.sourceVersion.create({
        data: {
          contentHash: createHash('sha256').update(content).digest('hex'),
          content,
          byteSize: content.length,
          sourceUrl: 'https://www.assembly.ca.gov/assemblymembers/04',
          fetchedAt: new Date('2026-10-27T00:00:00Z'),
          dataType: 'representatives',
        },
      });
    };

    /** The real sync's upsert, with a batch writer that runs each op. */
    const syncOne = (sourceVersionId?: string) =>
      new RepresentativesSyncService(db).sync(
        {
          fetchRepresentatives: async () => [
            {
              // As the mapper now emits it; the sync qualifies it (#1641).
              externalId: 'assembly-4',
              name: 'Test Member',
              chamber: 'Assembly',
              district: '4',
              party: 'Democratic',
              ...(sourceVersionId && { sourceVersionId }),
            },
          ],
        },
        undefined,
        'california',
        {
          regionName: 'California',
          normalizeDistrict: false,
          bioNoisePatterns: [],
          bioTrimPatterns: [],
        },
        async (items, _find, map) => {
          await db.$transaction(map(items) as never);
          return { processed: items.length, created: 1, updated: 0 };
        },
        () => '4',
      );

    it('links the rep to its page, and survives the page being deleted', async () => {
      const page = await archive();

      await syncOne(page.id);
      const linked = await db.representative.findUnique({
        where: { externalId: 'california-assembly-4' },
        select: { sourceVersionId: true },
      });
      expect(linked?.sourceVersionId).toBe(page.id);

      // ON DELETE SET NULL: the rep outlives its archived bytes.
      await db.sourceVersion.delete({ where: { id: page.id } });
      const after = await db.representative.findUnique({
        where: { externalId: 'california-assembly-4' },
        select: { sourceVersionId: true },
      });
      expect(after).not.toBeNull();
      expect(after?.sourceVersionId).toBeNull();
    });

    it('writes the roster when a page id does not exist, rather than roll it back', async () => {
      await syncOne('no-such-source-version');

      const row = await db.representative.findUnique({
        where: { externalId: 'california-assembly-4' },
        select: { sourceVersionId: true },
      });
      expect(row).not.toBeNull();
      expect(row?.sourceVersionId).toBeNull();
    });
  });

  describe('bios', () => {
    const create = (data: Record<string, unknown> = {}) =>
      db.representative.create({
        data: {
          externalId: 'ca-assembly-3',
          regionId: 'california',
          name: 'Member Vacant',
          chamber: 'Assembly',
          district: '3',
          party: 'Democratic',
          ...data,
        },
      });

    it('records a vacant seat’s decline, clears the last member’s bio and supersedes its claims', async () => {
      const rep = await create({
        bio: 'Jane Smith represented District 3.',
        bioSource: 'ai-generated',
        bioClaims: [{ sentence: 'Jane Smith represented District 3.' }],
        bioPromptHash: 'older-prompt',
        bioLlmDigest: DIGEST,
      });
      await db.claim.create({
        data: {
          subjectType: 'representative',
          subjectId: rep.id,
          text: 'Jane Smith represented District 3.',
        },
      });
      const service = new BioGeneratorService(
        undefined,
        promptClient(),
        llm('{ "bio": "", "wordCount": 0, "claims": [] }'),
        db,
      );

      await expect(service.generateOne(rep.id, 'California')).resolves.toBe(
        'skipped',
      );

      const row = await db.$queryRaw<
        {
          bio: string | null;
          bio_claims_is_sql_null: boolean;
          bio_prompt_hash: string;
        }[]
      >`SELECT bio, bio_claims IS NULL AS bio_claims_is_sql_null, bio_prompt_hash
          FROM representatives WHERE id = ${rep.id}`;
      expect(row[0].bio).toBeNull();
      expect(row[0].bio_claims_is_sql_null).toBe(true);
      expect(row[0].bio_prompt_hash).toBe(PROMPT_HASH);

      const current = await db.claim.count({
        where: {
          subjectType: 'representative',
          subjectId: rep.id,
          validUntil: null,
        },
      });
      expect(current).toBe(0);

      // And the seat is not asked about again.
      const { pending, current: n } = await service.selectStale(
        'California',
        'california',
      );
      expect([pending.length, n]).toEqual([0, 1]);
    });

    it('stamps a legacy bio through the real columns, after which nothing is stale', async () => {
      await create({
        name: 'Jane Smith',
        bio: 'Jane Smith represents District 3. She chairs the budget committee.',
        bioSource: 'ai-generated',
        // D7 (#1617): one that says more than the card; a card-only one is
        // stale however it is stamped (below).
        bioClaims: [
          { sentence: 'Jane Smith represents District 3.', origin: 'source' },
          { sentence: 'She chairs the budget committee.', origin: 'training' },
        ],
        bioPromptHash: PROMPT_HASH,
        bioLlmDigest: DIGEST,
      });
      const model = llm('unused');
      const service = new BioGeneratorService(
        undefined,
        promptClient(),
        model,
        db,
      );

      const first = await service.selectStale('California', 'california');
      expect([first.pending.length, first.current]).toEqual([0, 1]);
      const stamped = await db.representative.findUnique({
        where: { externalId: 'ca-assembly-3' },
        select: { bioSourceHash: true, bioConfigHash: true },
      });
      expect(stamped?.bioSourceHash).toMatch(/^[0-9a-f]{64}$/);
      expect(stamped?.bioConfigHash).toMatch(/^[0-9a-f]{64}$/);

      const second = await service.selectStale('California', 'california');
      expect([second.pending.length, second.current]).toEqual([0, 1]);
      expect(model.generate).not.toHaveBeenCalled();
    });

    it('never counts a legacy card-only bio as current (D7, #1617)', async () => {
      await create({
        name: 'Jane Smith',
        bio: 'Jane Smith represents District 3.',
        bioSource: 'ai-generated',
        bioClaims: [
          { sentence: 'Jane Smith represents District 3.', origin: 'source' },
        ],
        bioPromptHash: PROMPT_HASH,
        bioLlmDigest: DIGEST,
      });
      const service = new BioGeneratorService(
        undefined,
        promptClient(),
        llm('unused'),
        db,
      );

      const stale = await service.selectStale('California', 'california');
      expect([stale.pending.length, stale.current]).toEqual([1, 0]);
    });
  });

  /**
   * #1545: the roster's upsert clears the cached lists, then the AI bios are
   * written row by row. A visitor who reads the list in between caches it
   * without the new bio, and before this the sync never cleared it again: the
   * bio waited out the cache's lifetime, 4 hours in production.
   */
  describe('the cached lists after a sync writes bios', () => {
    /**
     * A sync of the one rep whose bio the model answers with `answer`, with
     * a visitor's read of the list between the roster and the bios; returns
     * what that read served.
     */
    const syncWithReadBetween = async (
      answer: string,
      query: RegionQueryService,
      cache: RegionCacheService,
      name = 'Test Member',
    ) => {
      let during: string | null | undefined;
      const bios = new BioGeneratorService(
        undefined,
        promptClient(),
        llm(answer),
        db,
      );
      const sync = new RepresentativesSyncService(
        db,
        bios,
        undefined, // committeeSummaryGenerator
        undefined, // legislativeCommitteeLinker
        undefined, // legislativeCommitteeDescriptions
        undefined, // entityActivitySummaries
        undefined, // metrics
        undefined, // childQueues: the bios run in this process
        undefined, // pipelineJobs
        cache,
      );
      await sync.sync(
        {
          fetchRepresentatives: async () => [
            {
              externalId: 'ca-assembly-5',
              name,
              chamber: 'Assembly',
              district: '5',
              party: 'Democratic',
            },
          ],
        },
        undefined,
        'california',
        {
          regionName: 'California',
          normalizeDistrict: false,
          bioNoisePatterns: [],
          bioTrimPatterns: [],
        },
        // As the orchestrator's upsert does: write, then clear the cache.
        // Then a visitor reads the list before the bios are written.
        async (items, _find, map) => {
          await db.$transaction(map(items) as never);
          await cache.invalidateCache('representatives:');
          during = (await query.getRepresentatives(0, 10)).items[0].bio;
          return { processed: items.length, created: 0, updated: 1 };
        },
        () => '5',
      );
      return during;
    };

    const fresh = () => {
      const cache = new RegionCacheService(
        new MemoryCache<string>({ ttlMs: 60_000, maxSize: 50 }),
      );
      return { cache, query: new RegionQueryService(db, cache) };
    };

    const createRep = (data: Record<string, unknown> = {}) =>
      db.representative.create({
        data: {
          externalId: 'ca-assembly-5',
          regionId: 'california',
          name: 'Test Member',
          chamber: 'Assembly',
          district: '5',
          party: 'Democratic',
          ...data,
        },
      });

    it('serves the new bio on the next read', async () => {
      await createRep();
      const { cache, query } = fresh();

      const during = await syncWithReadBetween(
        JSON.stringify({
          bio: 'Test Member represents Assembly District 5. She chairs the budget committee.',
          wordCount: 11,
          // D7 (#1617): kept only because it says more than the card.
          claims: [
            {
              sentence: 'Test Member represents Assembly District 5.',
              origin: 'source',
            },
            {
              sentence: 'She chairs the budget committee.',
              origin: 'training',
            },
          ],
        }),
        query,
        cache,
      );

      expect(during ?? null).toBeNull();
      const after = await query.getRepresentatives(0, 10);
      expect(after.items[0].bio).toBe(
        'Test Member represents Assembly District 5. She chairs the budget committee.',
      );
    });

    it("stops serving the last member's bio once a vacant seat declines it", async () => {
      // The roster now names the seat vacant. The decline clears the bio and
      // counts as skipped, not written.
      await createRep({
        name: 'Member Vacant',
        bio: 'Jane Smith represented District 5.',
        bioSource: 'ai-generated',
        bioPromptHash: 'older-prompt',
        bioLlmDigest: DIGEST,
      });
      const { cache, query } = fresh();

      const during = await syncWithReadBetween(
        '{ "bio": "", "wordCount": 0, "claims": [] }',
        query,
        cache,
        'Member Vacant',
      );

      expect(during).toBe('Jane Smith represented District 5.');
      const after = await query.getRepresentatives(0, 10);
      expect(after.items[0].bio ?? null).toBeNull();
    });
  });
});
