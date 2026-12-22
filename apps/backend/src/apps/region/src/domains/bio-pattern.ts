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
 * Spaces inside a character class or after a backslash are left as written.
 *
 * Case-insensitive, as before.
 */
export function compileBioPattern(source: string): RegExp {
  return new RegExp(spacesAsWhitespace(source), 'is');
}

/** Each run of literal spaces outside a character class, as `\s+`. */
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
      while (source[i + 1] === ' ') i++;
      out += String.raw`\s+`;
      continue;
    }
    out += ch;
  }
  return out;
}
