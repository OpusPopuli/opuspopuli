/**
 * The briefing's opening paragraph and its receipt (#1452) against a real
 * Postgres. Stubs the LLM and prompt-client (third-party IO); the value is
 * the real write and read of `briefing_summary_cache`, including the
 * prompt_version and llm_digest columns. Per CLAUDE.md the DB layer is never
 * mocked.
 *
 *   1. A generated paragraph is written with its full provenance, and the
 *      receipt returned matches what was written.
 *   2. The next request reads the same paragraph and the same receipt from
 *      the row, without calling the model again.
 */
import type { PromptClientService } from '@opuspopuli/prompt-client';
import type { ILLMProvider } from '@opuspopuli/llm-provider';
import {
  cleanDatabase,
  disconnectDatabase,
  createUser,
  getDbService,
} from '../utils';
import {
  BriefingSummaryService,
  type BriefingSummaryContext,
} from '../../../src/apps/knowledge/src/domains/briefing-summary/briefing-summary.service';
import { BriefingSummaryValidatorService } from '../../../src/apps/knowledge/src/domains/briefing-summary/briefing-summary-validator.service';

const PARAGRAPH =
  'Welcome back, Ana. The briefing below holds 5 bills, 7 representatives, 5 committees, and 1 proposition matched to your signals — 3 of the bills have a hearing, vote, or comment window opening within the next 30 days, with the top one affecting money and services directly.';

const CONTEXT: BriefingSummaryContext = {
  language: 'en',
  firstName: 'Ana',
  billCount: 5,
  repCount: 7,
  committeeCount: 5,
  propositionCount: 1,
  urgentBillCount: 3,
  topBillTopAxis: 'directMaterial',
};

function makeLlmStub(): ILLMProvider & { calls: number } {
  const llm: ILLMProvider & { calls: number } = {
    calls: 0,
    getName: () => 'stub',
    getModelName: () => 'stub-1',
    getModelDigest: () => Promise.resolve('stub-digest'),
    async isAvailable() {
      return true;
    },
    async generate() {
      llm.calls += 1;
      return {
        text: JSON.stringify({ paragraph: PARAGRAPH }),
        tokensUsed: 42,
        finishReason: 'stop',
      };
    },
    async *generateStream() {},
    async chat() {
      return { text: '', tokensUsed: 0, finishReason: 'stop' };
    },
  };
  return llm;
}

describe('BriefingSummaryService receipt (real DB)', () => {
  let service: BriefingSummaryService;
  let llm: ReturnType<typeof makeLlmStub>;

  beforeEach(async () => {
    await cleanDatabase();
    const db = await getDbService();
    llm = makeLlmStub();
    const promptClient = {
      getBriefingSummaryPrompt: jest.fn().mockResolvedValue({
        promptText: 'rendered briefing-summary prompt',
        promptHash: 'h'.repeat(64),
        promptVersion: 'v2',
      }),
    } as unknown as PromptClientService;
    service = new BriefingSummaryService(
      db,
      promptClient,
      new BriefingSummaryValidatorService(),
      llm,
    );
  });

  afterAll(async () => {
    await cleanDatabase();
    await disconnectDatabase();
  });

  it('writes the paragraph with its provenance, and serves the same receipt from the cache', async () => {
    const user = await createUser();

    const generated = await service.getOrGenerate(user.id, CONTEXT);

    expect(generated?.text).toBe(PARAGRAPH);
    expect(generated?.provenance).toEqual({
      promptHash: 'h'.repeat(64),
      promptVersion: 'v2',
      llmModel: 'stub-1',
      llmDigest: 'stub-digest',
      generatedAt: expect.any(Date),
    });

    const db = await getDbService();
    const row = await db.briefingSummaryCache.findUniqueOrThrow({
      where: { userId_language: { userId: user.id, language: 'en' } },
    });
    expect(row).toMatchObject({
      templateHash: 'h'.repeat(64),
      promptVersion: 'v2',
      llmProvider: 'stub',
      llmModel: 'stub-1',
      llmDigest: 'stub-digest',
    });

    const cached = await service.getOrGenerate(user.id, CONTEXT);

    expect(llm.calls).toBe(1);
    expect(cached).toEqual({
      text: PARAGRAPH,
      provenance: { ...generated?.provenance, generatedAt: row.computedAt },
    });
    expect(cached?.provenance.generatedAt?.getTime()).toBe(
      generated?.provenance.generatedAt?.getTime(),
    );
  });
});
