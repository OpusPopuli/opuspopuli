/**
 * The one-time model digest relabel (#1591) against the real schema.
 *
 * An integration test because the claim is about the database: that the
 * column lists name real columns (a typo would fail every boot's relabel,
 * silently, with a warning), that the UPDATE moves exactly the rows recorded
 * under the live manifest digest, and that it leaves updated_at and every
 * other digest alone. A mocked DB would only assert that SQL was sent.
 */

import { DbService } from '@opuspopuli/relationaldb-provider';

import {
  relabelModelDigests,
  type DigestSource,
} from 'src/common/model-digest/model-digest-relabel';
import {
  REGION_EMBEDDING_DIGEST_COLUMNS,
  REGION_LLM_DIGEST_COLUMNS,
} from 'src/apps/workers/region-worker/src/model-digest-relabel.service';
import { KNOWLEDGE_LLM_DIGEST_COLUMNS } from 'src/apps/knowledge/src/domains/model-digest-relabel.service';

import {
  cleanDatabase,
  createUser,
  disconnectDatabase,
  getDbService,
} from '../utils';

const REGION_ID = 'california';
const MANIFEST = 'e7a64ff1' + 'a'.repeat(56);
const WEIGHTS = '5c19f628' + 'b'.repeat(56);
/** Another manifest: a build we can no longer identify. */
const OTHER_MANIFEST = 'e6905fff' + 'c'.repeat(56);

const live: DigestSource = {
  getModelDigest: () => Promise.resolve(WEIGHTS),
  getManifestDigest: () => Promise.resolve(MANIFEST),
};

const silent = { log: () => undefined, warn: () => undefined };

describe('model digest relabel (#1591)', () => {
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

  const pageUrl = (n: number) => `https://example.test/civics/${n}`;

  async function seed(): Promise<{ userId: string }> {
    await db.civicsBlock.createMany({
      data: [
        { regionId: REGION_ID, sourceUrl: pageUrl(1), llmDigest: MANIFEST },
        { regionId: REGION_ID, sourceUrl: pageUrl(2), llmDigest: MANIFEST },
        {
          regionId: REGION_ID,
          sourceUrl: pageUrl(3),
          llmDigest: OTHER_MANIFEST,
        },
        { regionId: REGION_ID, sourceUrl: pageUrl(4), llmDigest: null },
        { regionId: REGION_ID, sourceUrl: pageUrl(5), llmDigest: 'unknown' },
      ],
    });
    await db.glossaryEntry.create({
      data: {
        regionId: REGION_ID,
        term: 'engrossed',
        slug: 'engrossed',
        definition: { verbatim: 'x', plainLanguage: 'x' },
        sourceUrl: pageUrl(1),
        llmDigest: MANIFEST,
      },
    });
    const user = await createUser();
    await db.briefingSummaryCache.create({
      data: {
        userId: user.id,
        language: 'en',
        summaryText: 'A paragraph.',
        llmDigest: MANIFEST,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    return { userId: user.id };
  }

  const run = () =>
    relabelModelDigests(db, silent, [
      {
        name: 'region llm',
        sources: [live],
        columns: REGION_LLM_DIGEST_COLUMNS,
      },
      {
        name: 'region embeddings',
        sources: [live],
        columns: REGION_EMBEDDING_DIGEST_COLUMNS,
      },
      {
        name: 'knowledge llm',
        sources: [live],
        columns: KNOWLEDGE_LLM_DIGEST_COLUMNS,
      },
    ]);

  const civicsDigests = async () =>
    (
      await db.civicsBlock.findMany({
        where: { regionId: REGION_ID },
        orderBy: { sourceUrl: 'asc' },
        select: { llmDigest: true },
      })
    ).map((r) => r.llmDigest);

  it('moves rows at the live manifest digest to the weights digest', async () => {
    const { userId } = await seed();

    await expect(run()).resolves.toBe(4);

    expect(await civicsDigests()).toEqual([
      WEIGHTS,
      WEIGHTS,
      OTHER_MANIFEST,
      null,
      'unknown',
    ]);
    const glossary = await db.glossaryEntry.findFirstOrThrow({
      where: { regionId: REGION_ID, slug: 'engrossed' },
    });
    expect(glossary.llmDigest).toBe(WEIGHTS);
    const briefing = await db.briefingSummaryCache.findFirstOrThrow({
      where: { userId },
    });
    expect(briefing.llmDigest).toBe(WEIGHTS);
  });

  it('leaves every other digest — and every other column — as recorded', async () => {
    await seed();
    const before = await db.civicsBlock.findMany({
      orderBy: { sourceUrl: 'asc' },
    });

    await run();

    const after = await db.civicsBlock.findMany({
      orderBy: { sourceUrl: 'asc' },
    });
    for (const [i, row] of after.entries()) {
      const { llmDigest: _a, ...rest } = row;
      const { llmDigest: _b, ...was } = before[i];
      expect(rest).toEqual(was);
    }
  });

  it('is a no-op the second time', async () => {
    await seed();
    await run();
    const once = await civicsDigests();

    await expect(run()).resolves.toBe(0);

    expect(await civicsDigests()).toEqual(once);
  });

  it('is safe when two processes run it at once', async () => {
    await seed();

    const [a, b] = await Promise.all([run(), run()]);

    expect(a + b).toBe(4);
    expect(await civicsDigests()).toEqual([
      WEIGHTS,
      WEIGHTS,
      OTHER_MANIFEST,
      null,
      'unknown',
    ]);
  });

  it('runs a statement against every listed column without error', async () => {
    // Empty tables: a misspelt table or column would throw here (and be
    // swallowed into a warning at boot), not silently match nothing.
    const errors: string[] = [];
    await relabelModelDigests(
      db,
      { log: () => undefined, warn: (m) => errors.push(m) },
      [
        {
          name: 'all',
          sources: [live],
          columns: [
            ...REGION_LLM_DIGEST_COLUMNS,
            ...REGION_EMBEDDING_DIGEST_COLUMNS,
            ...KNOWLEDGE_LLM_DIGEST_COLUMNS,
          ],
        },
      ],
    );
    expect(errors).toEqual([]);
  });
});
