/**
 * A region's bio noise or trim pattern, compiled for a bio that keeps its
 * paragraphs (#1617).
 *
 * The patterns in region configs were written against bios stored on one
 * line, so a literal space in one meant "the space between two words". Now
 * that a bio keeps the page's paragraphs, two words a pattern names may sit
 * either side of a paragraph break: Senator Wiener's page opens with a
 * language menu that arrives as "English\n\nSpanish\n\nChinese", which
 * `^English Spanish Chinese\s+` no longer matched. So a literal space
 * matches any run of whitespace, and `.` reaches across lines (`s`).
 * Spaces inside a character class or after a backslash are left as written,
 * and a quantified space (` *`, ` ?`, ` {2}`) keeps its quantifier, on one
 * whitespace character.
 *
 * Case-insensitive, as before.
 */
export function compileBioPattern(source: string): RegExp {
  return new RegExp(spacesAsWhitespace(source), 'is');
}

/**
 * Every pattern that compiles. One a region config gets wrong is reported
 * and skipped, so it cannot stop the region service loading, and the sync
 * and the scorecard apply the same set.
 */
export function compileBioPatterns(
  sources: readonly string[] | undefined,
  onInvalid: (source: string, error: unknown) => void = () => {},
): RegExp[] {
  return (sources ?? []).flatMap((source) => {
    try {
      return [compileBioPattern(source)];
    } catch (error) {
      onInvalid(source, error);
      return [];
    }
  });
}

const QUANTIFIER_START = new Set(['*', '+', '?', '{']);

/**
 * Each run of literal spaces outside a character class, as `\s+`. Where a
 * quantifier follows the run, its last space becomes `\s` for the
 * quantifier to apply to.
 */
function spacesAsWhitespace(source: string): string {
  let out = '';
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\\') {
      out += ch + (source[i + 1] ?? '');
      i++;
      continue;
    }
    if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    if (ch === ' ' && !inClass) {
      let run = 1;
      while (source[i + 1] === ' ') {
        run++;
        i++;
      }
      out += spaceRun(run, QUANTIFIER_START.has(source[i + 1] ?? ''));
      continue;
    }
    out += ch;
  }
  return out;
}

/** A run of spaces as whitespace; a quantified one ends in a bare `\s`. */
function spaceRun(length: number, quantified: boolean): string {
  if (!quantified) return String.raw`\s+`;
  return (length > 1 ? String.raw`\s+` : '') + String.raw`\s`;
}
