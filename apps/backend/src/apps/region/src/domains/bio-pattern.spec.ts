import { compileBioPattern } from './bio-pattern';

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
});
