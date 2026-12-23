import { compileBioPattern, compileBioPatterns } from './bio-pattern';

describe('compileBioPattern (#1617)', () => {
  it('lets a literal space match a paragraph break', () => {
    const p = compileBioPattern(String.raw`^English Spanish Chinese\s+`);
    expect(
      'English\n\nSpanish\n\nChinese\n\nFirst elected'.replace(p, ''),
    ).toBe('First elected');
  });

  it('lets . reach across a paragraph break', () => {
    const p = compileBioPattern(
      String.raw`^.{0,80}?\bAssemblymember, District \d+\s+`,
    );
    expect(
      'Buffy Wicks\n\nAssemblymember, District 14\n\nShe'.replace(p, ''),
    ).toBe('She');
  });

  it('leaves spaces in a character class and escaped spaces as written', () => {
    expect(compileBioPattern('[A-Za-z ]{2} x\\ y').source).toBe(
      String.raw`[A-Za-z ]{2}\s+x\ y`,
    );
  });

  it('stays case-insensitive', () => {
    expect(compileBioPattern('^home').test('Home page')).toBe(true);
  });

  it('keeps a quantified space quantified, on one whitespace character', () => {
    expect(compileBioPattern('^Home *Bio').source).toBe(
      String.raw`^Home\s*Bio`,
    );
    expect(compileBioPattern('^a ?b').source).toBe(String.raw`^a\s?b`);
    expect(compileBioPattern('^a {2}b').source).toBe(String.raw`^a\s{2}b`);
    expect(compileBioPattern('^a  +b').source).toBe(String.raw`^a\s+\s+b`);
    expect(compileBioPattern('^Home *Bio').test('HomeBio')).toBe(true);
    expect(compileBioPattern('^Home *Bio').test('Home\n\nBio')).toBe(true);
  });
});

describe('compileBioPatterns (#1617)', () => {
  it('skips and reports a pattern that does not compile', () => {
    const onInvalid = jest.fn();
    const patterns = compileBioPatterns(
      ['^ok', '^(unclosed', '^fine'],
      onInvalid,
    );
    expect(patterns.map((p) => p.source)).toEqual(['^ok', '^fine']);
    expect(onInvalid).toHaveBeenCalledWith(
      '^(unclosed',
      expect.any(SyntaxError),
    );
  });

  it('reads no patterns as none', () => {
    expect(compileBioPatterns(undefined)).toEqual([]);
  });
});
