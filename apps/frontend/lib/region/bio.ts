/**
 * A bio paragraph that is one of the page's subheadings ("Community
 * Leadership"): short, with no closing punctuation (#1617). Shown in a
 * heavier weight rather than as a heading element, so it does not add to
 * the page's heading outline (#1623).
 */
export function isBioSubheading(paragraph: string): boolean {
  return paragraph.length <= 60 && !/[.!?:;,)"”’]$/.test(paragraph);
}
