/**
 * The links in an agenda's passage (#1495), so a reader can follow the
 * webinar link or write to the address it names. The words stay the
 * agenda's: this only says which runs of them are links.
 *
 * - an https address is linked as it is;
 * - an email address becomes a `mailto:` link;
 * - anything else, an http address included, stays text.
 *
 * Sentence punctuation after an address ("…to clerk@county.gov.") isn't
 * part of it.
 */
export type AgendaPart = { readonly at: number } & (
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "link"; readonly text: string; readonly href: string }
);

const ADDRESS =
  /https:\/\/[^\s<>"]+|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;

/** Punctuation that ends a sentence, not an address. */
const TRAILING = /[.,;:!?)\]]+$/;

export function agendaParts(text: string): AgendaPart[] {
  const parts: AgendaPart[] = [];
  let at = 0;
  for (const match of Array.from(text.matchAll(ADDRESS))) {
    const address = match[0].replace(TRAILING, "");
    const start = match.index;
    if (start > at) {
      parts.push({ at, kind: "text", text: text.slice(at, start) });
    }
    parts.push({
      at: start,
      kind: "link",
      text: address,
      href: address.startsWith("https://") ? address : `mailto:${address}`,
    });
    at = start + address.length;
  }
  if (at < text.length) parts.push({ at, kind: "text", text: text.slice(at) });
  return parts;
}

/** A passage's paragraphs (its lines), each with where it starts. */
export function agendaParagraphs(
  text: string,
): { readonly at: number; readonly text: string }[] {
  const paragraphs: { at: number; text: string }[] = [];
  let at = 0;
  for (const line of text.split("\n")) {
    if (line.trim() !== "") paragraphs.push({ at, text: line });
    at += line.length + 1;
  }
  return paragraphs;
}
