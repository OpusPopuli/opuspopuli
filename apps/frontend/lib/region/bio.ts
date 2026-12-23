/**
 * A bio paragraph that is one of the page's subheadings ("Community
 * Leadership"): short, with no closing punctuation (#1617). Shown in a
 * heavier weight rather than as a heading element, so it does not add to
 * the page's heading outline (#1623).
 */
export function isBioSubheading(paragraph: string): boolean {
  return (
    !paragraph.startsWith(LIST_ITEM_MARK) &&
    paragraph.length <= 60 &&
    !/[.!?:;,)"”’]$/.test(paragraph)
  );
}

/**
 * How the sync marks a list item from the official page: "• " opens its
 * paragraph (`htmlToReadableText`'s paragraph mode, #1617).
 */
const LIST_ITEM_MARK = "• ";

export type BioBlock =
  | { kind: "paragraph"; text: string; subheading: boolean }
  | { kind: "list"; items: string[] };

/**
 * A stored bio as the blocks the page renders: paragraphs, with each run of
 * list items gathered into one list (#1617). Without the list, "Lynda
 * brings:" was followed by eight short lines, each in bold as a subheading.
 */
export function bioBlocks(bio: string): BioBlock[] {
  const blocks: BioBlock[] = [];
  const paragraphs = bio
    .split(/\n\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  for (const p of paragraphs) {
    if (!p.startsWith(LIST_ITEM_MARK)) {
      blocks.push({
        kind: "paragraph",
        text: p,
        subheading: isBioSubheading(p),
      });
      continue;
    }
    const item = p.slice(LIST_ITEM_MARK.length).trim();
    const last = blocks.at(-1);
    if (last?.kind === "list") last.items.push(item);
    else blocks.push({ kind: "list", items: [item] });
  }
  return blocks;
}
