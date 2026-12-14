import {
  explanationFields,
  type ExplanationRow,
} from './explanation-provenance';

/**
 * The one rule every explanation reader shares (#1586): an explanation comes
 * with its receipt, and no text means no receipt.
 */
describe('explanationFields', () => {
  const ROW: ExplanationRow = {
    relevanceExplanation: 'Caps rent costs in 94110.',
    templateHash: 'h'.repeat(64),
    promptVersion: 'v3',
    llmModel: 'qwen3.5:9b',
    llmDigest: 'd'.repeat(64),
    computedAt: new Date('2026-12-01T02:00:00Z'),
  };

  it('returns the explanation with the receipt that names what made it', () => {
    expect(explanationFields(ROW)).toEqual({
      relevanceExplanation: 'Caps rent costs in 94110.',
      relevanceExplanationProvenance: {
        promptHash: 'h'.repeat(64),
        promptVersion: 'v3',
        llmModel: 'qwen3.5:9b',
        llmDigest: 'd'.repeat(64),
        generatedAt: ROW.computedAt,
      },
    });
  });

  it('leaves unrecorded fields absent, for the receipt to say "Not recorded"', () => {
    const fields = explanationFields({
      ...ROW,
      promptVersion: null,
      llmDigest: null,
    });
    expect(fields.relevanceExplanationProvenance).toEqual({
      promptHash: 'h'.repeat(64),
      promptVersion: undefined,
      llmModel: 'qwen3.5:9b',
      llmDigest: undefined,
      generatedAt: ROW.computedAt,
    });
  });

  it.each([
    ['no row', undefined],
    [
      'a null explanation (skip, rejection)',
      { ...ROW, relevanceExplanation: null },
    ],
    ['an empty explanation', { ...ROW, relevanceExplanation: '' }],
  ])('returns neither explanation nor receipt for %s', (_label, row) => {
    expect(explanationFields(row)).toEqual({});
  });
});
