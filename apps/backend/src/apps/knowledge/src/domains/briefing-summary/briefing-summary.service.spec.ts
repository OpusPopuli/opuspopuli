import { Test, TestingModule } from '@nestjs/testing';
import { createMock } from '@golevelup/ts-jest';
import { DbService } from '@opuspopuli/relationaldb-provider';
import { createMockDbClient } from '@opuspopuli/relationaldb-provider/testing';
import type { MockDbClient } from '@opuspopuli/relationaldb-provider/testing';
import {
  PromptClientService,
  type PromptServiceResponse,
} from '@opuspopuli/prompt-client';
import type { ILLMProvider } from '@opuspopuli/llm-provider';

import {
  BriefingSummaryService,
  type BriefingSummaryContext,
} from './briefing-summary.service';
import { BriefingSummaryValidatorService } from './briefing-summary-validator.service';

const ctx: BriefingSummaryContext = {
  language: 'en',
  firstName: 'Rodney',
  billCount: 5,
  repCount: 7,
  committeeCount: 5,
  propositionCount: 1,
  urgentBillCount: 3,
  topBillTopAxis: 'directMaterial',
};

const VALID_PARAGRAPH =
  'Welcome back, Rodney. The briefing below holds 5 bills, 7 representatives, 5 committees, and 1 proposition matched to your signals — 3 of the bills had legislative action in the last 60 days, with the top one affecting money and services directly.';

const DIGEST = 'e'.repeat(64);

function makePromptResponse(
  overrides: Partial<PromptServiceResponse> = {},
): PromptServiceResponse {
  return {
    promptText: 'rendered prompt',
    promptHash: 'hash-v1',
    promptVersion: 'v1',
    ...overrides,
  };
}

describe('BriefingSummaryService', () => {
  let service: BriefingSummaryService;
  let db: MockDbClient;
  let promptClient: jest.Mocked<PromptClientService>;
  let llm: jest.Mocked<ILLMProvider>;
  let validator: BriefingSummaryValidatorService;

  beforeEach(async () => {
    db = createMockDbClient();
    promptClient = createMock<PromptClientService>();
    llm = createMock<ILLMProvider>();
    validator = new BriefingSummaryValidatorService();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BriefingSummaryService,
        { provide: DbService, useValue: db },
        { provide: PromptClientService, useValue: promptClient },
        { provide: BriefingSummaryValidatorService, useValue: validator },
        { provide: 'LLM_ANALYSIS_PROVIDER', useValue: llm },
      ],
    }).compile();

    service = module.get(BriefingSummaryService);

    // Default prompt-service response (template-hash probe + render
    // both succeed). Individual tests override as needed.
    promptClient.getBriefingSummaryPrompt.mockResolvedValue(
      makePromptResponse(),
    );
    llm.getName.mockReturnValue('ollama');
    llm.getModelName.mockReturnValue('nemotron-3.5-lightning:30b-a3b');
    llm.getModelDigest.mockResolvedValue(DIGEST);
  });

  describe('cache hit', () => {
    it('returns cached text and never calls the LLM when cache is fresh + hash matches', async () => {
      const computedAt = new Date();
      db.briefingSummaryCache.findUnique.mockResolvedValue({
        id: 'cache-1',
        userId: 'u-1',
        language: 'en',
        summaryText: 'cached paragraph from a prior visit',
        templateHash: 'hash-v1',
        promptVersion: 'v1',
        llmProvider: 'ollama',
        llmModel: 'qwen3.5:9b',
        llmDigest: DIGEST,
        variantId: null,
        tokensOut: 1234,
        computedAt,
        expiresAt: new Date(Date.now() + 60_000),
      });

      const result = await service.getOrGenerate('u-1', ctx);

      // #1452: the receipt is read from the row that holds the text.
      expect(result).toEqual({
        text: 'cached paragraph from a prior visit',
        provenance: {
          promptHash: 'hash-v1',
          promptVersion: 'v1',
          llmModel: 'qwen3.5:9b',
          llmDigest: DIGEST,
          generatedAt: computedAt,
        },
      });
      expect(llm.generate).not.toHaveBeenCalled();
      expect(db.briefingSummaryCache.upsert).not.toHaveBeenCalled();
    });

    it('treats expired rows as miss and regenerates', async () => {
      db.briefingSummaryCache.findUnique.mockResolvedValue({
        id: 'cache-1',
        userId: 'u-1',
        language: 'en',
        summaryText: 'stale paragraph',
        templateHash: 'hash-v1',
        llmProvider: 'ollama',
        llmModel: 'qwen3.5:9b',
        promptVersion: null,
        llmDigest: null,
        variantId: null,
        tokensOut: 0,
        computedAt: new Date(),
        expiresAt: new Date(Date.now() - 1_000), // expired
      });
      llm.generate.mockResolvedValue({
        text: JSON.stringify({ paragraph: VALID_PARAGRAPH }),
        tokensUsed: 100,
      });

      const result = await service.getOrGenerate('u-1', ctx);

      expect(result?.text).toBe(VALID_PARAGRAPH);
      expect(llm.generate).toHaveBeenCalledTimes(1);
      expect(db.briefingSummaryCache.upsert).toHaveBeenCalledTimes(1);
    });

    it('treats template-hash mismatch as miss and regenerates (upstream rephrase)', async () => {
      // Prompt-service returns hash-v2 for the probe + the real render;
      // cache row was written with hash-v1 → invalidate.
      promptClient.getBriefingSummaryPrompt.mockResolvedValue(
        makePromptResponse({ promptHash: 'hash-v2' }),
      );
      db.briefingSummaryCache.findUnique.mockResolvedValue({
        id: 'cache-1',
        userId: 'u-1',
        language: 'en',
        summaryText: 'paragraph from when template was v1',
        templateHash: 'hash-v1',
        llmProvider: 'ollama',
        llmModel: 'qwen3.5:9b',
        promptVersion: null,
        llmDigest: null,
        variantId: null,
        tokensOut: 0,
        computedAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
      });
      llm.generate.mockResolvedValue({
        text: JSON.stringify({ paragraph: VALID_PARAGRAPH }),
        tokensUsed: 100,
      });

      const result = await service.getOrGenerate('u-1', ctx);

      expect(result?.text).toBe(VALID_PARAGRAPH);
      expect(llm.generate).toHaveBeenCalledTimes(1);
    });
  });

  describe('cache miss → generate', () => {
    beforeEach(() => {
      db.briefingSummaryCache.findUnique.mockResolvedValue(null);
    });

    it('calls LLM, validates, and writes the cache on the happy path', async () => {
      llm.generate.mockResolvedValue({
        text: JSON.stringify({ paragraph: VALID_PARAGRAPH }),
        tokensUsed: 137,
      });

      const result = await service.getOrGenerate('u-1', ctx);

      expect(result?.text).toBe(VALID_PARAGRAPH);
      expect(db.briefingSummaryCache.upsert).toHaveBeenCalledTimes(1);
      const upsertCall = db.briefingSummaryCache.upsert.mock.calls[0][0];
      expect(upsertCall.create.summaryText).toBe(VALID_PARAGRAPH);
      expect(upsertCall.create.templateHash).toBe('hash-v1');
      expect(upsertCall.create.tokensOut).toBe(137);
    });

    it('records the prompt version and model build, and returns the same receipt it wrote (#1452)', async () => {
      llm.generate.mockResolvedValue({
        text: JSON.stringify({ paragraph: VALID_PARAGRAPH }),
        tokensUsed: 137,
      });

      const result = await service.getOrGenerate('u-1', ctx);

      const { create, update } =
        db.briefingSummaryCache.upsert.mock.calls[0][0];
      for (const written of [create, update]) {
        expect(written).toMatchObject({
          templateHash: 'hash-v1',
          promptVersion: 'v1',
          llmProvider: 'ollama',
          llmModel: 'nemotron-3.5-lightning:30b-a3b',
          llmDigest: DIGEST,
        });
      }
      expect(result?.provenance).toEqual({
        promptHash: 'hash-v1',
        promptVersion: 'v1',
        llmModel: 'nemotron-3.5-lightning:30b-a3b',
        llmDigest: DIGEST,
        generatedAt: create.computedAt,
      });
    });

    it('records the experiment variant that chose the prompt, off the receipt (#1649)', async () => {
      promptClient.getBriefingSummaryPrompt.mockResolvedValue(
        makePromptResponse({ experimentId: 'exp-1', variantName: 'variant_b' }),
      );
      llm.generate.mockResolvedValue({
        text: JSON.stringify({ paragraph: VALID_PARAGRAPH }),
        tokensUsed: 100,
      });

      const result = await service.getOrGenerate('u-1', ctx);

      const { create, update } =
        db.briefingSummaryCache.upsert.mock.calls[0][0];
      expect(create.variantId).toBe('variant_b');
      expect(update.variantId).toBe('variant_b');
      expect(result?.provenance).not.toHaveProperty('variantId');
    });

    it('records no variant when no experiment served the prompt', async () => {
      llm.generate.mockResolvedValue({
        text: JSON.stringify({ paragraph: VALID_PARAGRAPH }),
        tokensUsed: 100,
      });

      await service.getOrGenerate('u-1', ctx);

      expect(
        db.briefingSummaryCache.upsert.mock.calls[0][0].create.variantId,
      ).toBeNull();
    });

    it('records an unresolvable model build as unknown, and still serves the paragraph', async () => {
      llm.getModelDigest.mockRejectedValue(new Error('ollama /api/show 500'));
      llm.generate.mockResolvedValue({
        text: JSON.stringify({ paragraph: VALID_PARAGRAPH }),
        tokensUsed: 100,
      });

      const result = await service.getOrGenerate('u-1', ctx);

      expect(result?.text).toBe(VALID_PARAGRAPH);
      expect(result?.provenance.llmDigest).toBeUndefined();
      expect(
        db.briefingSummaryCache.upsert.mock.calls[0][0].create.llmDigest,
      ).toBeNull();
    });

    it('names no model when the prompt came back without a hash', async () => {
      promptClient.getBriefingSummaryPrompt.mockResolvedValue(
        makePromptResponse({ promptHash: undefined }),
      );
      llm.generate.mockResolvedValue({
        text: JSON.stringify({ paragraph: VALID_PARAGRAPH }),
        tokensUsed: 100,
      });

      const result = await service.getOrGenerate('u-1', ctx);

      // Every row of the receipt reads "Not recorded", which is true.
      expect(result?.provenance).toEqual({
        promptHash: undefined,
        promptVersion: undefined,
        llmModel: undefined,
        llmDigest: undefined,
        generatedAt: expect.any(Date),
      });
      expect(llm.getModelDigest).not.toHaveBeenCalled();
    });

    it('strips ```json fences from LLM output before parsing', async () => {
      llm.generate.mockResolvedValue({
        text:
          '```json\n' +
          JSON.stringify({ paragraph: VALID_PARAGRAPH }) +
          '\n```',
        tokensUsed: 100,
      });

      const result = await service.getOrGenerate('u-1', ctx);

      expect(result?.text).toBe(VALID_PARAGRAPH);
      expect(db.briefingSummaryCache.upsert).toHaveBeenCalledTimes(1);
    });

    it('returns null and skips the cache write when LLM emits { skip: true }', async () => {
      llm.generate.mockResolvedValue({
        text: JSON.stringify({ skip: true, reason: 'all counts zero' }),
        tokensUsed: 10,
      });

      const result = await service.getOrGenerate('u-1', ctx);

      expect(result).toBeNull();
      expect(db.briefingSummaryCache.upsert).not.toHaveBeenCalled();
    });

    it('returns null and skips the cache write when LLM emits malformed JSON', async () => {
      llm.generate.mockResolvedValue({
        text: 'not even close to JSON',
        tokensUsed: 5,
      });

      const result = await service.getOrGenerate('u-1', ctx);

      expect(result).toBeNull();
      expect(db.briefingSummaryCache.upsert).not.toHaveBeenCalled();
    });

    it('returns null and skips the cache write when the validator rejects the paragraph', async () => {
      // Persuasive language — caught by BriefingSummaryValidatorService.
      const persuasive = `${VALID_PARAGRAPH} You should call your rep before Friday.`;
      llm.generate.mockResolvedValue({
        text: JSON.stringify({ paragraph: persuasive }),
        tokensUsed: 100,
      });

      const result = await service.getOrGenerate('u-1', ctx);

      expect(result).toBeNull();
      expect(db.briefingSummaryCache.upsert).not.toHaveBeenCalled();
    });

    it('returns null and skips the cache write when the LLM throws', async () => {
      llm.generate.mockRejectedValue(new Error('Ollama unreachable'));

      const result = await service.getOrGenerate('u-1', ctx);

      expect(result).toBeNull();
      expect(db.briefingSummaryCache.upsert).not.toHaveBeenCalled();
    });

    it('returns null when the prompt-service render call throws', async () => {
      // Both the probe AND the render call throw — service treats both
      // as `llm_failed`.
      promptClient.getBriefingSummaryPrompt.mockRejectedValue(
        new Error('prompt-service 503'),
      );

      const result = await service.getOrGenerate('u-1', ctx);

      expect(result).toBeNull();
      expect(llm.generate).not.toHaveBeenCalled();
      expect(db.briefingSummaryCache.upsert).not.toHaveBeenCalled();
    });

    it('still surfaces the paragraph when the cache write fails (DB hiccup)', async () => {
      llm.generate.mockResolvedValue({
        text: JSON.stringify({ paragraph: VALID_PARAGRAPH }),
        tokensUsed: 100,
      });
      db.briefingSummaryCache.upsert.mockRejectedValue(
        new Error('connection refused'),
      );

      const result = await service.getOrGenerate('u-1', ctx);

      expect(result?.text).toBe(VALID_PARAGRAPH);
    });
  });

  describe('concurrent in-flight coalescing', () => {
    it('only fires one LLM call when two requests race for the same (user, language)', async () => {
      db.briefingSummaryCache.findUnique.mockResolvedValue(null);
      // Hold the LLM call open so both peers enter the in-flight map.
      let resolveLlm: (value: {
        text: string;
        tokensUsed: number;
      }) => void = () => {};
      const llmPromise = new Promise<{ text: string; tokensUsed: number }>(
        (resolve) => {
          resolveLlm = resolve;
        },
      );
      llm.generate.mockReturnValue(llmPromise);

      const first = service.getOrGenerate('u-1', ctx);
      const second = service.getOrGenerate('u-1', ctx);

      // Resolve the held LLM call; both callers should now wake up.
      resolveLlm({
        text: JSON.stringify({ paragraph: VALID_PARAGRAPH }),
        tokensUsed: 100,
      });
      const [r1, r2] = await Promise.all([first, second]);

      expect(r1?.text).toBe(VALID_PARAGRAPH);
      // The coalesced caller gets the receipt too, not just the text.
      expect(r2).toEqual(r1);
      expect(r2?.provenance.promptVersion).toBe('v1');
      expect(llm.generate).toHaveBeenCalledTimes(1);
      // Only one cache write because only one generate ran.
      expect(db.briefingSummaryCache.upsert).toHaveBeenCalledTimes(1);
    });

    it('re-runs after the first call completes (not stuck after coalesce)', async () => {
      db.briefingSummaryCache.findUnique.mockResolvedValue(null);
      llm.generate.mockResolvedValue({
        text: JSON.stringify({ paragraph: VALID_PARAGRAPH }),
        tokensUsed: 100,
      });

      await service.getOrGenerate('u-1', ctx);
      // Second call — in-flight map cleared after first finished; this
      // should fire a fresh LLM call (no cache hit because we didn't
      // wire up the mock to return the just-upserted row).
      await service.getOrGenerate('u-1', ctx);

      expect(llm.generate).toHaveBeenCalledTimes(2);
    });
  });
});
