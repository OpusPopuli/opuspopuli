import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { createMock } from '@golevelup/ts-jest';

import { KnowledgeService } from './knowledge.service';
import { EmbeddingsService } from '@opuspopuli/embeddings-provider';
import {
  IVectorDBProvider,
  IVectorDocument,
} from '@opuspopuli/vectordb-provider';
import { ILLMProvider, GenerateResult } from '@opuspopuli/llm-provider';
import { PromptClientService } from '@opuspopuli/prompt-client';

describe('KnowledgeService', () => {
  let knowledgeService: KnowledgeService;
  let embeddingsService: EmbeddingsService;
  let vectorDB: IVectorDBProvider;
  let llm: ILLMProvider;
  let promptClient: PromptClientService;

  const mockEmbeddings = [[0.1, 0.2, 0.3]];
  const mockTexts = ['chunk 1', 'chunk 2'];
  const mockQueryEmbedding = [0.1, 0.2, 0.3];

  beforeEach(async () => {
    const mockVectorDB: Partial<IVectorDBProvider> = {
      getName: jest.fn().mockReturnValue('MockVectorDB'),
      createEmbeddings: jest.fn().mockResolvedValue(undefined),
      queryEmbeddings: jest.fn().mockResolvedValue([]),
      deleteEmbeddingsByDocumentId: jest.fn().mockResolvedValue(undefined),
      getDimensions: jest.fn().mockReturnValue(384),
    };

    const mockLLM: Partial<ILLMProvider> = {
      getName: jest.fn().mockReturnValue('MockLLM'),
      getModelName: jest.fn().mockReturnValue('mock-model'),
      getModelDigest: jest.fn().mockResolvedValue('sha256:mock-digest'),
      generate: jest.fn().mockResolvedValue({
        text: '{"answer":"Generated answer","sourcedFrom":["mock context"]}',
        tokensUsed: 100,
      } as GenerateResult),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        KnowledgeService,
        {
          provide: EmbeddingsService,
          useValue: createMock<EmbeddingsService>(),
        },
        {
          provide: 'VECTOR_DB_PROVIDER',
          useValue: mockVectorDB,
        },
        {
          provide: 'LLM_ANALYSIS_PROVIDER',
          useValue: mockLLM,
        },
        {
          provide: PromptClientService,
          useValue: {
            getRAGPrompt: jest.fn().mockResolvedValue({
              promptText: 'mock RAG prompt',
              promptHash: 'mock-hash',
              promptVersion: 'v1',
            }),
          },
        },
      ],
    }).compile();

    knowledgeService = module.get<KnowledgeService>(KnowledgeService);
    embeddingsService = module.get<EmbeddingsService>(EmbeddingsService);
    vectorDB = module.get<IVectorDBProvider>('VECTOR_DB_PROVIDER');
    llm = module.get<ILLMProvider>('LLM_ANALYSIS_PROVIDER');
    promptClient = module.get(PromptClientService);

    // The vector store records the model that produced each vector and ranks
    // only within its space (#1289), so every path through this service now
    // asks the embeddings provider what is running.
    embeddingsService.getProviderInfo = jest.fn().mockReturnValue({
      model: 'nomic-embed-text-v2-moe:latest',
      dimensions: 768,
    });
  });

  /**
   * #1150. VECTORDB_DIMENSIONS is configured independently of
   * EMBEDDINGS_PROVIDER, so the two can disagree. When they do, the failure
   * is a per-document insert error or a silently empty retrieval — the
   * vector(1536)-vs-384 incident that gave the region path the same
   * assertion (#1074). A boot failure is the right blast radius: every
   * embedding written after a mismatch is unusable.
   */
  describe('vector width assertion at boot (#1150)', () => {
    it('starts when the provider and store agree', async () => {
      embeddingsService.getProviderInfo = jest
        .fn()
        .mockReturnValue({ dimensions: 384 });

      await expect(knowledgeService.onModuleInit()).resolves.toBeUndefined();
    });

    it('refuses to start when they disagree', async () => {
      embeddingsService.getProviderInfo = jest
        .fn()
        .mockReturnValue({ dimensions: 768 });

      await expect(knowledgeService.onModuleInit()).rejects.toThrow(
        /768-dimension vectors but the vector store expects 384/,
      );
    });

    // The message has to say what to do, not just that something is wrong:
    // the fix is re-embedding the corpus, not editing a number until it boots.
    it('says a width change needs re-embedding, not a config edit', async () => {
      embeddingsService.getProviderInfo = jest
        .fn()
        .mockReturnValue({ dimensions: 1536 });

      await expect(knowledgeService.onModuleInit()).rejects.toThrow(
        /re-embedding/,
      );
    });

    /**
     * The other way the knowledge path can be wrong at boot (#1156): widths
     * that agree perfectly while the model was never pulled, which otherwise
     * shows up as a 404 per embed call behind a healthy service.
     */
    it('refuses to start when the model is not available', async () => {
      embeddingsService.getProviderInfo = jest
        .fn()
        .mockReturnValue({ dimensions: 384 });
      embeddingsService.assertProviderReady = jest
        .fn()
        .mockRejectedValue(new Error('model "x" is not installed'));

      await expect(knowledgeService.onModuleInit()).rejects.toThrow(
        /not installed/,
      );
    });
  });

  it('services should be defined', () => {
    expect(knowledgeService).toBeDefined();
    expect(embeddingsService).toBeDefined();
    expect(vectorDB).toBeDefined();
    expect(llm).toBeDefined();
  });

  describe('indexDocument', () => {
    it('should index a document successfully', async () => {
      embeddingsService.getEmbeddingsForText = jest.fn().mockResolvedValue({
        embeddings: mockEmbeddings,
        texts: mockTexts,
      });

      await knowledgeService.indexDocument('user-1', 'doc-1', 'Test content');

      expect(embeddingsService.getEmbeddingsForText).toHaveBeenCalledWith(
        'Test content',
      );
      expect(vectorDB.createEmbeddings).toHaveBeenCalledWith(
        'user-1',
        'doc-1',
        mockEmbeddings,
        mockTexts,
        'nomic-embed-text-v2-moe:latest',
      );
    });

    it('should throw error when indexing fails', async () => {
      embeddingsService.getEmbeddingsForText = jest
        .fn()
        .mockRejectedValue(new Error('Embedding failed'));

      await expect(
        knowledgeService.indexDocument('user-1', 'doc-1', 'Test content'),
      ).rejects.toThrow('Embedding failed');
    });
  });

  describe('answerQuery', () => {
    it('should answer a query using RAG', async () => {
      const mockResults: IVectorDocument[] = [
        {
          id: '1',
          content: 'Context chunk 1',
          embedding: [],
          metadata: { source: 'doc-1', userId: 'user-1' },
        },
        {
          id: '2',
          content: 'Context chunk 2',
          embedding: [],
          metadata: { source: 'doc-1', userId: 'user-1' },
        },
      ];

      embeddingsService.getEmbeddingsForQuery = jest
        .fn()
        .mockResolvedValue(mockQueryEmbedding);
      vectorDB.queryEmbeddings = jest.fn().mockResolvedValue(mockResults);
      llm.generate = jest.fn().mockResolvedValue({
        text: '{"answer":"This is the answer based on context.","sourcedFrom":["Context chunk 1"]}',
        tokensUsed: 50,
      });

      const answer = await knowledgeService.answerQuery(
        'user-1',
        'What is the topic?',
      );

      expect(embeddingsService.getEmbeddingsForQuery).toHaveBeenCalledWith(
        'What is the topic?',
      );
      expect(vectorDB.queryEmbeddings).toHaveBeenCalledWith(
        mockQueryEmbedding,
        'user-1',
        3,
        'nomic-embed-text-v2-moe:latest',
      );
      expect(llm.generate).toHaveBeenCalled();
      expect(answer).toEqual({
        answer: 'This is the answer based on context.',
        sourcedFrom: ['Context chunk 1'],
        // The answer names the prompt and model that wrote it (#1649).
        provenance: {
          promptHash: 'mock-hash',
          promptVersion: 'v1',
          llmModel: 'mock-model',
          llmDigest: 'sha256:mock-digest',
          generatedAt: expect.any(Date),
        },
      });
    });

    it('warns when the answer came from the local prompt copy (#1649)', async () => {
      // The receipt then names a hash prompt-service may not publish, so the
      // stand-in must be visible to an operator.
      embeddingsService.getEmbeddingsForQuery = jest
        .fn()
        .mockResolvedValue(mockQueryEmbedding);
      vectorDB.queryEmbeddings = jest.fn().mockResolvedValue([
        {
          id: '1',
          content: 'Context chunk 1',
          embedding: [],
          metadata: { source: 'doc-1', userId: 'user-1' },
        },
      ]);
      llm.generate = jest.fn().mockResolvedValue({
        text: '{"answer":"a","sourcedFrom":[]}',
      });
      (promptClient.getRAGPrompt as jest.Mock).mockResolvedValueOnce({
        promptText: 'local prompt',
        promptHash: 'local-hash',
        promptVersion: 'v4',
        fallback: true,
      });
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      const answer = await knowledgeService.answerQuery('user-1', 'q');

      expect(answer.provenance?.promptHash).toBe('local-hash');
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('local prompt copy (v4)'),
      );
      warn.mockRestore();
    });

    it('should return no-info result when no context is found', async () => {
      embeddingsService.getEmbeddingsForQuery = jest
        .fn()
        .mockResolvedValue(mockQueryEmbedding);
      vectorDB.queryEmbeddings = jest.fn().mockResolvedValue([]);

      const answer = await knowledgeService.answerQuery(
        'user-1',
        'Unknown topic?',
      );

      expect(answer).toEqual({
        answer:
          'I could not find any relevant information to answer your question.',
        sourcedFrom: [],
      });
      expect(llm.generate).not.toHaveBeenCalled();
    });

    // Replaces "should return no-info result when semantic search fails",
    // which asserted the #1150 defect: retrieval failure was reported to the
    // user as "I could not find any relevant information to answer your
    // question." That is false — nothing was searched. Telling someone their
    // question has no answer in the corpus, when the corpus was never
    // consulted, is the worst failure mode this tool has.
    it('propagates a retrieval failure instead of reporting "no information"', async () => {
      embeddingsService.getEmbeddingsForQuery = jest
        .fn()
        .mockRejectedValue(new Error('Query embedding failed'));

      await expect(
        knowledgeService.answerQuery('user-1', 'Test query'),
      ).rejects.toThrow('Query embedding failed');

      // And it must not answer from nothing.
      expect(llm.generate).not.toHaveBeenCalled();
    });

    it('should fall back gracefully when LLM returns non-JSON text', async () => {
      const mockResults: IVectorDocument[] = [
        {
          id: '1',
          content: 'Some context',
          embedding: [],
          metadata: { source: 'doc-1', userId: 'user-1' },
        },
      ];

      embeddingsService.getEmbeddingsForQuery = jest
        .fn()
        .mockResolvedValue(mockQueryEmbedding);
      vectorDB.queryEmbeddings = jest.fn().mockResolvedValue(mockResults);
      llm.generate = jest.fn().mockResolvedValue({
        text: 'Plain text answer with no JSON',
        tokensUsed: 20,
      });

      const { provenance, ...answer } = await knowledgeService.answerQuery(
        'user-1',
        'Test?',
      );

      expect(provenance?.promptHash).toBe('mock-hash');
      expect(answer).toEqual({
        answer: 'Plain text answer with no JSON',
        sourcedFrom: [],
      });
    });

    it('should fall back gracefully when LLM returns wrong-shape JSON', async () => {
      const mockResults: IVectorDocument[] = [
        {
          id: '1',
          content: 'Some context',
          embedding: [],
          metadata: { source: 'doc-1', userId: 'user-1' },
        },
      ];

      embeddingsService.getEmbeddingsForQuery = jest
        .fn()
        .mockResolvedValue(mockQueryEmbedding);
      vectorDB.queryEmbeddings = jest.fn().mockResolvedValue(mockResults);
      llm.generate = jest.fn().mockResolvedValue({
        text: '{"text":"answer","sources":[]}',
        tokensUsed: 20,
      });

      const { provenance, ...answer } = await knowledgeService.answerQuery(
        'user-1',
        'Test?',
      );

      expect(provenance?.promptHash).toBe('mock-hash');
      expect(answer).toEqual({
        answer: '{"text":"answer","sources":[]}',
        sourcedFrom: [],
      });
    });

    it('should strip markdown code fences from LLM response before parsing', async () => {
      const mockResults: IVectorDocument[] = [
        {
          id: '1',
          content: 'Some context',
          embedding: [],
          metadata: { source: 'doc-1', userId: 'user-1' },
        },
      ];

      embeddingsService.getEmbeddingsForQuery = jest
        .fn()
        .mockResolvedValue(mockQueryEmbedding);
      vectorDB.queryEmbeddings = jest.fn().mockResolvedValue(mockResults);
      llm.generate = jest.fn().mockResolvedValue({
        text: '```json\n{"answer":"Fenced answer","sourcedFrom":["ctx"]}\n```',
        tokensUsed: 30,
      });

      const { provenance, ...answer } = await knowledgeService.answerQuery(
        'user-1',
        'Test?',
      );

      expect(provenance?.promptHash).toBe('mock-hash');
      expect(answer).toEqual({
        answer: 'Fenced answer',
        sourcedFrom: ['ctx'],
      });
    });
  });

  describe('searchText', () => {
    it('should return paginated search results with metadata', async () => {
      const mockResults: IVectorDocument[] = [
        {
          id: '1',
          content: 'Result 1',
          embedding: [],
          metadata: { source: 'doc-1', userId: 'user-1' },
          score: 0.95,
        },
        {
          id: '2',
          content: 'Result 2',
          embedding: [],
          metadata: { source: 'doc-2', userId: 'user-1' },
          score: 0.85,
        },
      ];

      embeddingsService.getEmbeddingsForQuery = jest
        .fn()
        .mockResolvedValue(mockQueryEmbedding);
      vectorDB.queryEmbeddings = jest.fn().mockResolvedValue(mockResults);

      const results = await knowledgeService.searchText(
        'user-1',
        'search term',
        0,
        10,
      );

      expect(results).toEqual({
        results: [
          { content: 'Result 1', documentId: 'doc-1', score: 0.95 },
          { content: 'Result 2', documentId: 'doc-2', score: 0.85 },
        ],
        total: 2,
        hasMore: false,
      });
      // Fetches skip + take + 1 = 0 + 10 + 1 = 11
      expect(vectorDB.queryEmbeddings).toHaveBeenCalledWith(
        mockQueryEmbedding,
        'user-1',
        11,
        'nomic-embed-text-v2-moe:latest',
      );
    });

    // Replaces "should return empty results when search fails" (#1150). An
    // empty page and a broken search are different answers, and the caller
    // cannot tell them apart if both return `{ results: [], total: 0 }`.
    it('propagates a retrieval failure instead of returning an empty page', async () => {
      embeddingsService.getEmbeddingsForQuery = jest
        .fn()
        .mockRejectedValue(new Error('Search failed'));

      await expect(
        knowledgeService.searchText('user-1', 'search term'),
      ).rejects.toThrow('Search failed');
    });

    it('should use default skip=0 and take=10', async () => {
      embeddingsService.getEmbeddingsForQuery = jest
        .fn()
        .mockResolvedValue(mockQueryEmbedding);
      vectorDB.queryEmbeddings = jest.fn().mockResolvedValue([]);

      await knowledgeService.searchText('user-1', 'search term');

      // Default: skip=0, take=10, so fetches 0+10+1=11
      expect(vectorDB.queryEmbeddings).toHaveBeenCalledWith(
        mockQueryEmbedding,
        'user-1',
        11,
        'nomic-embed-text-v2-moe:latest',
      );
    });

    it('should indicate hasMore when more results exist', async () => {
      const mockResults: IVectorDocument[] = [
        {
          id: '1',
          content: 'Result 1',
          embedding: [],
          metadata: { source: 'doc-1', userId: 'user-1' },
          score: 0.95,
        },
        {
          id: '2',
          content: 'Result 2',
          embedding: [],
          metadata: { source: 'doc-2', userId: 'user-1' },
          score: 0.85,
        },
        {
          id: '3',
          content: 'Result 3',
          embedding: [],
          metadata: { source: 'doc-3', userId: 'user-1' },
          score: 0.75,
        },
      ];

      embeddingsService.getEmbeddingsForQuery = jest
        .fn()
        .mockResolvedValue(mockQueryEmbedding);
      vectorDB.queryEmbeddings = jest.fn().mockResolvedValue(mockResults);

      // Request take=2, but 3 results exist
      const results = await knowledgeService.searchText(
        'user-1',
        'search term',
        0,
        2,
      );

      expect(results.results).toHaveLength(2);
      expect(results.hasMore).toBe(true);
      expect(results.total).toBe(3);
    });

    it('should support pagination with skip', async () => {
      const mockResults: IVectorDocument[] = [
        {
          id: '1',
          content: 'Result 1',
          embedding: [],
          metadata: { source: 'doc-1', userId: 'user-1' },
          score: 0.95,
        },
        {
          id: '2',
          content: 'Result 2',
          embedding: [],
          metadata: { source: 'doc-2', userId: 'user-1' },
          score: 0.85,
        },
        {
          id: '3',
          content: 'Result 3',
          embedding: [],
          metadata: { source: 'doc-3', userId: 'user-1' },
          score: 0.75,
        },
      ];

      embeddingsService.getEmbeddingsForQuery = jest
        .fn()
        .mockResolvedValue(mockQueryEmbedding);
      vectorDB.queryEmbeddings = jest.fn().mockResolvedValue(mockResults);

      // Skip first 2 results
      const results = await knowledgeService.searchText(
        'user-1',
        'search term',
        2,
        2,
      );

      expect(results.results).toHaveLength(1);
      expect(results.results[0].content).toBe('Result 3');
      expect(results.hasMore).toBe(false);
    });
  });

  describe('deleteDocumentEmbeddings', () => {
    it('should delete document embeddings', async () => {
      await knowledgeService.deleteDocumentEmbeddings('user-1', 'doc-1');

      expect(vectorDB.deleteEmbeddingsByDocumentId).toHaveBeenCalledWith(
        'doc-1',
      );
    });

    it('should throw error when deletion fails', async () => {
      vectorDB.deleteEmbeddingsByDocumentId = jest
        .fn()
        .mockRejectedValue(new Error('Deletion failed'));

      await expect(
        knowledgeService.deleteDocumentEmbeddings('user-1', 'doc-1'),
      ).rejects.toThrow('Deletion failed');
    });
  });
});
