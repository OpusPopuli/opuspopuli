import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { createMock } from '@golevelup/ts-jest';
import { PromptClientService } from '@opuspopuli/prompt-client';
import type { ILLMProvider } from '@opuspopuli/common';
import { DbService } from '@opuspopuli/relationaldb-provider';

import {
  LegislativeCommitteeDescriptionGeneratorService,
  committeeDescriptionConfigHash,
} from './legislative-committee-description-generator.service';
import { inputHash } from './generated-output-key';

describe('LegislativeCommitteeDescriptionGeneratorService', () => {
  async function buildService(
    opts: {
      withDeps?: boolean;
      withDb?: boolean;
      configValues?: Record<string, string | undefined>;
      dbRows?: Array<{
        id: string;
        name: string;
        chamber: string;
        description?: string | null;
        descriptionPromptHash?: string | null;
        descriptionLlmDigest?: string | null;
        descriptionSourceHash?: string | null;
        descriptionConfigHash?: string | null;
      }>;
    } = {},
  ) {
    const {
      withDeps = true,
      withDb = true,
      configValues = {},
      dbRows = [],
    } = opts;

    const mockPromptClient = createMock<PromptClientService>();
    mockPromptClient.getDocumentAnalysisPrompt.mockResolvedValue({
      promptText: 'built prompt',
      promptHash: 'hash',
      promptVersion: '1.0.0',
    });
    mockPromptClient.getPromptHash.mockResolvedValue('hash');

    const mockLlm = {
      getModelName: jest.fn().mockReturnValue('qwen-test:9b'),
      // #1281: the weights behind the tag, resolved by the provider.
      getModelDigest: jest.fn().mockResolvedValue('stub-digest'),
      generate: jest.fn(),
    } as unknown as jest.Mocked<ILLMProvider>;

    const mockConfig = {
      get: jest.fn((key: string) => configValues[key]),
    } as unknown as ConfigService;

    const mockDb = {
      legislativeCommittee: {
        findMany: jest.fn().mockResolvedValue(dbRows),
        findFirst: jest.fn(
          async ({ where }: { where: { id: string } }) =>
            dbRows.find((r) => r.id === where.id) ?? null,
        ),
        update: jest.fn().mockResolvedValue(undefined),
      },
    } as unknown as DbService;

    const providers: unknown[] = [
      LegislativeCommitteeDescriptionGeneratorService,
    ];
    if (withDeps) {
      providers.push(
        { provide: ConfigService, useValue: mockConfig },
        { provide: PromptClientService, useValue: mockPromptClient },
        { provide: 'LLM_ANALYSIS_PROVIDER', useValue: mockLlm },
      );
    }
    if (withDb) {
      providers.push({ provide: DbService, useValue: mockDb });
    }

    const module: TestingModule = await Test.createTestingModule({
      providers: providers as Parameters<
        typeof Test.createTestingModule
      >[0]['providers'],
    }).compile();

    return {
      service: module.get(LegislativeCommitteeDescriptionGeneratorService),
      promptClient: mockPromptClient,
      llm: mockLlm,
      db: mockDb as DbService & {
        legislativeCommittee: { findMany: jest.Mock; update: jest.Mock };
      },
    };
  }

  describe('when dependencies are unavailable', () => {
    it('returns silently with no db, prompt client, or llm', async () => {
      const built = await buildService({ withDeps: false, withDb: false });
      await expect(
        built.service.generateMissingDescriptions(),
      ).resolves.toBeUndefined();
    });

    it('returns silently when db is wired but prompt client + llm are not', async () => {
      const built = await buildService({ withDeps: false });
      await built.service.generateMissingDescriptions();
      expect(built.db.legislativeCommittee.findMany).not.toHaveBeenCalled();
    });
  });

  describe('candidate selection', () => {
    it('selects every live committee — staleness, not a missing description, decides', async () => {
      const built = await buildService();
      await built.service.generateMissingDescriptions();
      const findManyArgs =
        built.db.legislativeCommittee.findMany.mock.calls[0][0];
      expect(findManyArgs.where).toEqual({ deletedAt: null });
    });

    it('returns early when no candidates exist', async () => {
      const built = await buildService({ dbRows: [] });
      await built.service.generateMissingDescriptions();
      expect(built.llm.generate).not.toHaveBeenCalled();
      expect(built.db.legislativeCommittee.update).not.toHaveBeenCalled();
    });
  });

  describe('cap handling', () => {
    const three = [
      { id: 'a', name: 'Budget', chamber: 'Assembly' },
      { id: 'b', name: 'Health', chamber: 'Assembly' },
      { id: 'c', name: 'Education', chamber: 'Assembly' },
    ];

    it('caps the stale committees it generates at the env default', async () => {
      const built = await buildService({
        configValues: {
          LEGISLATIVE_COMMITTEE_DESCRIPTION_MAX_COMMITTEES: '2',
        },
        dbRows: three,
      });
      built.llm.generate.mockResolvedValue({
        text: '{"description":"ok"}',
      } as Awaited<ReturnType<ILLMProvider['generate']>>);

      await built.service.generateMissingDescriptions();

      expect(built.llm.generate).toHaveBeenCalledTimes(2);
    });

    it('mutation-arg override beats env default', async () => {
      const built = await buildService({
        configValues: {
          LEGISLATIVE_COMMITTEE_DESCRIPTION_MAX_COMMITTEES: '5',
        },
        dbRows: three,
      });
      built.llm.generate.mockResolvedValue({
        text: '{"description":"ok"}',
      } as Awaited<ReturnType<ILLMProvider['generate']>>);

      await built.service.generateMissingDescriptions(1);

      expect(built.llm.generate).toHaveBeenCalledTimes(1);
    });

    it('generates every stale committee when no cap is configured', async () => {
      const built = await buildService({ dbRows: three });
      built.llm.generate.mockResolvedValue({
        text: '{"description":"ok"}',
      } as Awaited<ReturnType<ILLMProvider['generate']>>);

      await built.service.generateMissingDescriptions();

      expect(built.llm.generate).toHaveBeenCalledTimes(3);
    });
  });

  describe('prompt formatting', () => {
    it('formats committee identity as Chamber + Committee Name and routes to the right prompt', async () => {
      const built = await buildService({
        dbRows: [{ id: 'c1', name: 'Health', chamber: 'Assembly' }],
      });
      built.llm.generate.mockResolvedValue({
        text: '{"description":"Considers public-health bills."}',
      } as Awaited<ReturnType<ILLMProvider['generate']>>);

      await built.service.generateMissingDescriptions();

      const promptArg =
        built.promptClient.getDocumentAnalysisPrompt.mock.calls[0][0];
      expect(promptArg.documentType).toBe('legislative-committee-description');
      expect(promptArg.text).toContain('Chamber: Assembly');
      expect(promptArg.text).toContain('Committee Name: Health');
    });
  });

  describe('response parsing', () => {
    const base = { id: 'c1', name: 'Budget', chamber: 'Assembly' };

    it('tier-1: persists description from a clean JSON response', async () => {
      const built = await buildService({ dbRows: [base] });
      built.llm.generate.mockResolvedValue({
        text: '{"description":"Reviews the state budget."}',
      } as Awaited<ReturnType<ILLMProvider['generate']>>);

      await built.service.generateMissingDescriptions();

      expect(built.db.legislativeCommittee.update).toHaveBeenCalledWith({
        where: { id: 'c1' },
        data: expect.objectContaining({
          description: 'Reviews the state budget.',
          descriptionPromptHash: 'hash',
          descriptionPromptVersion: '1.0.0',
          descriptionLlmModel: 'qwen-test:9b',
          descriptionLlmDigest: 'stub-digest',
        }),
      });
    });

    it('tier-1: explicit `null` ("name too generic") stores no description, but records the verdict', async () => {
      const built = await buildService({ dbRows: [base] });
      built.llm.generate.mockResolvedValue({
        text: '{"description":null}',
      } as Awaited<ReturnType<ILLMProvider['generate']>>);

      await built.service.generateMissingDescriptions();

      expect(built.db.legislativeCommittee.update).toHaveBeenCalledWith({
        where: { id: 'c1' },
        data: expect.objectContaining({ description: null }),
      });
    });

    it('tier-2: salvages description field from a truncated response', async () => {
      const built = await buildService({ dbRows: [base] });
      built.llm.generate.mockResolvedValue({
        text: '{"description":"Considers fiscal-impact legislation",',
      } as Awaited<ReturnType<ILLMProvider['generate']>>);

      await built.service.generateMissingDescriptions();

      expect(built.db.legislativeCommittee.update).toHaveBeenCalledWith({
        where: { id: 'c1' },
        data: expect.objectContaining({
          description: 'Considers fiscal-impact legislation',
          descriptionPromptHash: 'hash',
          descriptionPromptVersion: '1.0.0',
          descriptionLlmModel: 'qwen-test:9b',
          descriptionLlmDigest: 'stub-digest',
        }),
      });
    });

    it('returns without update when both tiers fail', async () => {
      const built = await buildService({ dbRows: [base] });
      built.llm.generate.mockResolvedValue({
        text: 'no json at all',
      } as Awaited<ReturnType<ILLMProvider['generate']>>);

      await built.service.generateMissingDescriptions();

      expect(built.db.legislativeCommittee.update).not.toHaveBeenCalled();
    });

    it('swallows LLM errors so one failed committee does not cancel peers', async () => {
      const built = await buildService({
        dbRows: [
          { ...base, id: 'c1' },
          { ...base, id: 'c2', name: 'Survivor' },
        ],
      });
      built.llm.generate
        .mockRejectedValueOnce(new Error('flake'))
        .mockResolvedValueOnce({
          text: '{"description":"ok"}',
        } as Awaited<ReturnType<ILLMProvider['generate']>>);

      await built.service.generateMissingDescriptions();

      expect(built.db.legislativeCommittee.update).toHaveBeenCalledTimes(1);
      expect(built.db.legislativeCommittee.update).toHaveBeenCalledWith({
        where: { id: 'c2' },
        data: expect.objectContaining({
          description: 'ok',
          descriptionPromptHash: 'hash',
          descriptionPromptVersion: '1.0.0',
          descriptionLlmModel: 'qwen-test:9b',
          descriptionLlmDigest: 'stub-digest',
        }),
      });
    });
  });

  describe('the skip key (representatives Phase B)', () => {
    const sourceHash = inputHash('Chamber: Assembly\nCommittee Name: Budget');
    const row = (stored: Record<string, unknown> = {}) => ({
      id: 'c-1',
      name: 'Budget',
      chamber: 'Assembly',
      description: 'Reviews the state budget.',
      descriptionPromptHash: 'hash',
      descriptionLlmDigest: 'stub-digest',
      ...stored,
    });

    it('makes no call for a description current on every axis', async () => {
      const built = await buildService({
        dbRows: [
          row({
            descriptionSourceHash: sourceHash,
            descriptionConfigHash: committeeDescriptionConfigHash(200),
          }),
        ],
      });
      const { pending, current } = await built.service.selectStale();
      expect([pending.length, current]).toEqual([0, 1]);
      expect(built.llm.generate).not.toHaveBeenCalled();
    });

    it('stamps a legacy description instead of regenerating it', async () => {
      const built = await buildService({ dbRows: [row()] });
      const { pending, current } = await built.service.selectStale();
      expect([pending.length, current]).toEqual([0, 1]);
      expect(built.db.legislativeCommittee.update).toHaveBeenCalledWith({
        where: { id: 'c-1' },
        data: {
          descriptionSourceHash: sourceHash,
          descriptionConfigHash: committeeDescriptionConfigHash(200),
        },
      });
    });

    it('records a declined description, so the committee is not asked again', async () => {
      // Before: a deliberate null ("name too generic") left description NULL,
      // and the committee was asked again every run.
      const built = await buildService({
        dbRows: [{ id: 'c-2', name: 'Rules', chamber: 'Senate' }],
      });
      built.llm.generate.mockResolvedValue({
        text: '{"description":null}',
      } as Awaited<ReturnType<ILLMProvider['generate']>>);

      await expect(built.service.generateOne('c-2')).resolves.toBe('skipped');
      expect(built.db.legislativeCommittee.update).toHaveBeenCalledWith({
        where: { id: 'c-2' },
        data: expect.objectContaining({
          description: null,
          descriptionPromptHash: 'hash',
          descriptionSourceHash: inputHash(
            'Chamber: Senate\nCommittee Name: Rules',
          ),
        }),
      });
    });

    it('keeps an existing description the model declines to rewrite', async () => {
      // A decline over text we have is the model failing: recording it would
      // erase the description, or stamp the old text with this prompt.
      const built = await buildService({
        dbRows: [row({ descriptionPromptHash: 'older-prompt' })],
      });
      built.llm.generate.mockResolvedValue({
        text: '{"description":null}',
      } as Awaited<ReturnType<ILLMProvider['generate']>>);

      await expect(built.service.generateOne('c-1')).resolves.toBe('failed');
      expect(built.db.legislativeCommittee.update).not.toHaveBeenCalled();
    });

    it('the job re-checks: no call for a description that became current after it was queued', async () => {
      const built = await buildService({
        dbRows: [
          row({
            descriptionSourceHash: sourceHash,
            descriptionConfigHash: committeeDescriptionConfigHash(200),
          }),
        ],
      });
      await expect(built.service.generateOne('c-1')).resolves.toBe('unchanged');
      expect(built.llm.generate).not.toHaveBeenCalled();
    });

    it('the job stamps a legacy description and reports it unchanged', async () => {
      const built = await buildService({ dbRows: [row()] });
      await expect(built.service.generateOne('c-1')).resolves.toBe('unchanged');
      expect(built.llm.generate).not.toHaveBeenCalled();
      expect(built.db.legislativeCommittee.update).toHaveBeenCalledWith({
        where: { id: 'c-1' },
        data: {
          descriptionSourceHash: sourceHash,
          descriptionConfigHash: committeeDescriptionConfigHash(200),
        },
      });
    });
  });

  describe('scoped to a region (#1596)', () => {
    it("selects only the committees of the region's chambers", async () => {
      const built = await buildService();
      await built.service.selectStale(undefined, {
        regionId: 'california',
        chambers: ['Assembly', 'Senate'],
      });
      expect(
        built.db.legislativeCommittee.findMany.mock.calls[0][0].where,
      ).toEqual({ deletedAt: null, chamber: { in: ['Assembly', 'Senate'] } });
    });

    it('selects none for a region whose reps sit in no legislative chamber', async () => {
      const built = await buildService();
      await built.service.selectStale(undefined, {
        regionId: 'california-napa',
        chambers: ['Board of Supervisors'],
      });
      expect(
        built.db.legislativeCommittee.findMany.mock.calls[0][0].where.chamber,
      ).toEqual({ in: ['Board of Supervisors'] });
    });
  });
});
