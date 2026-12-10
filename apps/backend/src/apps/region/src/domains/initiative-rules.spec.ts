import {
  countyRuleOf,
  signaturesFor,
  statewideRuleOf,
} from './initiative-rules';

const LAW = {
  citation: 'Example Elections Code §100',
  url: 'https://law.example.gov/elec/100',
};

/** A region config with one vote-total source carrying the given fields. */
const configWith = (fields: Record<string, unknown>) => ({
  dataSources: [
    { dataType: 'meetings', url: 'https://example.gov/agendas' },
    {
      dataType: 'county_thresholds',
      url: 'https://elections.example.gov/sov.xlsx',
      bulk: { format: 'xlsx', xlsx: { sumAllValueColumns: true } },
      ...fields,
    },
  ],
});

const COUNTY = {
  ...LAW,
  share: 0.1,
  specialElectionShare: 0.2,
  denominator: 'governor_votes',
};
const STATEWIDE = {
  citation: 'Example Constitution, article 2',
  url: 'https://law.example.gov/const/2',
  statuteShare: 0.05,
  amendmentShare: 0.08,
  rounding: 'nearest',
};

describe('countyRuleOf', () => {
  it('reads the rule from the vote-total source, rounding up by default', () => {
    expect(countyRuleOf(configWith({ legalBasis: COUNTY }))).toEqual({
      ...LAW,
      share: 0.1,
      specialElectionShare: 0.2,
      rounding: 'up',
      denominator: 'governor_votes',
    });
  });

  it.each([
    ['no config', null],
    ['no vote-total source', { dataSources: [] }],
    ['a citation with no share', configWith({ legalBasis: LAW })],
    [
      'a share with no denominator',
      configWith({ legalBasis: { ...LAW, share: 0.1 } }),
    ],
    [
      'a share written as a percentage',
      configWith({ legalBasis: { ...COUNTY, share: 10 } }),
    ],
    [
      'a link that is not https',
      configWith({ legalBasis: { ...COUNTY, url: 'ftp://law.example.gov' } }),
    ],
  ])('gives no rule for %s', (_label, config) => {
    expect(countyRuleOf(config)).toBeNull();
  });

  it('drops a special-election tier that is not above the rule', () => {
    expect(
      countyRuleOf(
        configWith({ legalBasis: { ...COUNTY, specialElectionShare: 0.05 } }),
      )?.specialElectionShare,
    ).toBeNull();
  });
});

describe('statewideRuleOf', () => {
  it("reads the state's rule, with the county rule's denominator", () => {
    expect(
      statewideRuleOf(
        configWith({ legalBasis: COUNTY, statewideInitiative: STATEWIDE }),
      ),
    ).toEqual({ ...STATEWIDE, denominator: 'governor_votes' });
  });

  it('gives none without the county rule it shares a denominator with', () => {
    expect(
      statewideRuleOf(
        configWith({ legalBasis: LAW, statewideInitiative: STATEWIDE }),
      ),
    ).toBeNull();
  });

  it('gives none with a share missing', () => {
    expect(
      statewideRuleOf(
        configWith({
          legalBasis: COUNTY,
          statewideInitiative: { ...STATEWIDE, amendmentShare: undefined },
        }),
      ),
    ).toBeNull();
  });
});

describe('signaturesFor', () => {
  it('rounds up, never stating a requirement below the share', () => {
    expect(signaturesFor(50_737, 0.1, 'up')).toBe(5_074);
    expect(signaturesFor(1_234, 0.1, 'up')).toBe(124);
  });

  it('asks for no signature the law does not, where floating point would', () => {
    // 100 × 0.07 is 7.000000000000001 in floating point.
    expect(signaturesFor(100, 0.07, 'up')).toBe(7);
    expect(signaturesFor(50_740, 0.1, 'up')).toBe(5_074);
  });

  it('rounds to the nearest signature where the rule says so', () => {
    // The figures published for 10,933,018 votes.
    expect(signaturesFor(10_933_018, 0.05, 'nearest')).toBe(546_651);
    expect(signaturesFor(10_933_018, 0.08, 'nearest')).toBe(874_641);
    expect(signaturesFor(10_933_018, 0.08, 'up')).toBe(874_642);
  });
});
