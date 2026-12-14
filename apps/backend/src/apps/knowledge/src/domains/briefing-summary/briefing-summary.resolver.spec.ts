import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { GqlContext } from 'src/common/utils/graphql-context';
import { BriefingSummaryResolver } from './briefing-summary.resolver';
import type {
  BriefingSummaryResult,
  BriefingSummaryService,
} from './briefing-summary.service';
import { BriefingSummaryArgs } from './dto/briefing-summary.args.dto';

const ARGS: BriefingSummaryArgs = {
  language: 'es-MX',
  billCount: 5,
  repCount: 7,
  committeeCount: 5,
  propositionCount: 1,
  urgentBillCount: 3,
  firstName: '  Ana  ',
  topBillTopAxis: 'directMaterial',
};

const RESULT: BriefingSummaryResult = {
  text: 'Buenos días, Ana. Su resumen tiene 5 proyectos de ley.',
  provenance: {
    promptHash: 'h'.repeat(64),
    promptVersion: 'v1',
    llmModel: 'nemotron-3.5-lightning:30b-a3b',
    llmDigest: 'd'.repeat(64),
    generatedAt: new Date('2026-12-14T08:00:00Z'),
  },
};

const context = { req: { user: { id: 'u-1' } } } as unknown as GqlContext;

describe('BriefingSummaryResolver', () => {
  let getOrGenerate: jest.Mock;
  let resolver: BriefingSummaryResolver;

  beforeEach(() => {
    getOrGenerate = jest.fn().mockResolvedValue(RESULT);
    resolver = new BriefingSummaryResolver({
      getOrGenerate,
    } as unknown as BriefingSummaryService);
  });

  it('returns the paragraph with its receipt (#1452)', async () => {
    await expect(
      resolver.myBriefingSummaryResult(ARGS, context),
    ).resolves.toEqual(RESULT);
  });

  it('keeps the deprecated query returning the paragraph alone', async () => {
    await expect(resolver.myBriefingSummary(ARGS, context)).resolves.toBe(
      RESULT.text,
    );
  });

  it.each([
    [
      'myBriefingSummary',
      (r: BriefingSummaryResolver): Promise<unknown> =>
        r.myBriefingSummary(ARGS, context),
    ],
    [
      'myBriefingSummaryResult',
      (r: BriefingSummaryResolver): Promise<unknown> =>
        r.myBriefingSummaryResult(ARGS, context),
    ],
  ])('%s returns null when no paragraph was written', async (_n, query) => {
    getOrGenerate.mockResolvedValue(null);
    await expect(query(resolver)).resolves.toBeNull();
  });

  it('builds the same prompt context for both queries', async () => {
    await resolver.myBriefingSummary(ARGS, context);
    await resolver.myBriefingSummaryResult(ARGS, context);

    const expected = {
      language: 'es',
      firstName: 'Ana',
      billCount: 5,
      repCount: 7,
      committeeCount: 5,
      propositionCount: 1,
      urgentBillCount: 3,
      topBillTopAxis: 'directMaterial',
    };
    expect(getOrGenerate).toHaveBeenNthCalledWith(1, 'u-1', expected);
    expect(getOrGenerate).toHaveBeenNthCalledWith(2, 'u-1', expected);
  });

  it('clamps counts and drops an unknown axis at the trust boundary', async () => {
    await resolver.myBriefingSummaryResult(
      {
        ...ARGS,
        language: 'en',
        billCount: 10_000,
        repCount: -3,
        urgentBillCount: 2.7,
        firstName: '   ',
        topBillTopAxis: 'partisanship',
      },
      context,
    );

    expect(getOrGenerate).toHaveBeenCalledWith(
      'u-1',
      expect.objectContaining({
        language: 'en',
        billCount: 200,
        repCount: 0,
        urgentBillCount: 2,
        firstName: null,
        topBillTopAxis: null,
      }),
    );
  });
});

/**
 * The global ValidationPipe runs with `whitelist`, which strips any property
 * without a class-validator decorator. Every argument must survive it.
 */
describe('BriefingSummaryArgs', () => {
  it('keeps every argument under a whitelisting validator', async () => {
    const args = plainToInstance(BriefingSummaryArgs, ARGS);
    expect(await validate(args, { whitelist: true })).toEqual([]);
    expect(args).toEqual(ARGS);
  });

  it('accepts the optional arguments as absent', async () => {
    const required: Partial<BriefingSummaryArgs> = { ...ARGS };
    delete required.firstName;
    delete required.topBillTopAxis;
    const args = plainToInstance(BriefingSummaryArgs, required);
    expect(await validate(args, { whitelist: true })).toEqual([]);
  });

  it('accepts the optional arguments as explicit nulls, as the page sends them', async () => {
    const args = plainToInstance(BriefingSummaryArgs, {
      ...ARGS,
      firstName: null,
      topBillTopAxis: null,
    });
    expect(await validate(args, { whitelist: true })).toEqual([]);
  });

  it('accepts any first name the profile column can hold', async () => {
    const args = plainToInstance(BriefingSummaryArgs, {
      ...ARGS,
      firstName: 'x'.repeat(255),
    });
    expect(await validate(args, { whitelist: true })).toEqual([]);
  });

  it('refuses a first name longer than any profile holds', async () => {
    const args = plainToInstance(BriefingSummaryArgs, {
      ...ARGS,
      firstName: 'x'.repeat(256),
    });
    const errors = await validate(args, { whitelist: true });
    expect(errors.map((e) => e.property)).toEqual(['firstName']);
  });
});
