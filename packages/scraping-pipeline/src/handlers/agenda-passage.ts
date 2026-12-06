import type {
  AgendaPassage,
  Meeting,
  PublicCommentConfig,
} from "@opuspopuli/common";

/**
 * How to give public comment, read from each upcoming meeting's agenda
 * (#1495).
 *
 * A board prints its full instructions in every agenda, and the remote
 * details (a webinar link, an ID, a password) change with each meeting, so
 * they're read per meeting rather than once per board. The words are the
 * agenda's own: the passage between two labels the region config names,
 * with page furniture dropped and the PDF's wrapped lines rejoined. Nothing
 * is paraphrased, so nothing can be invented.
 */

/** pdf-parse's marker between pages: "-- 1 of 23 --". */
const PAGE_MARKER = /^-- \d+ of \d+ --$/;

/** A passage longer than this means `to` wasn't where it should be. */
export const MAX_PASSAGE_CHARS = 4000;

/**
 * A line the layout wrapped runs most of the passage's width; a line that
 * ends a paragraph usually stops short. A fraction of the longest line.
 */
const WRAPPED_WIDTH = 0.7;

/** At most this many upcoming meetings' agendas are read in one run. */
export const MAX_AGENDAS_PER_RUN = 10;

/** A numbered item starts its own line: "2. LISTEN AND PARTICIPATE". */
const LIST_ITEM = /^\d+\.\s/;

/** A line that ends a sentence or introduces what follows. */
const ENDS_A_LINE = /[.:]$/;

/** A line ending with a link: a link isn't continued on the next line. */
const ENDS_WITH_LINK = /https?:\/\/\S+$/;

/** A line starting in lower case continues a sentence, unless it's a link. */
const CONTINUES = /^(?!https?:\/\/)[a-z]/;

/**
 * The passage between `from` (kept) and `to` (not kept), or null when
 * either label is missing or the passage is implausibly long. A changed
 * agenda is then reported, not guessed at.
 */
export function agendaPassage(
  text: string,
  config: PublicCommentConfig,
): string | null {
  const start = text.indexOf(config.from);
  if (start < 0) return null;
  const end = text.indexOf(config.to, start + config.from.length);
  if (end < 0) return null;
  const drop = (config.dropLines ?? []).map(
    (pattern) => new RegExp(`^(?:${pattern})$`),
  );
  const lines = text
    .slice(start, end)
    .split(/[\n\f]/)
    .map((line) => line.replaceAll(/\s+/g, " ").trim())
    .filter(
      (line) =>
        line !== "" &&
        !PAGE_MARKER.test(line) &&
        !drop.some((pattern) => pattern.test(line)),
    );
  const passage = rejoin(lines).join("\n");
  if (passage.length > MAX_PASSAGE_CHARS) return null;
  return passage === "" ? null : passage;
}

/**
 * The passage's paragraphs. A line joins the one before it when it starts
 * in lower case (a sentence carried over), or when the one before ran the
 * width of the page and ended mid-sentence, and this one isn't a numbered
 * item. A line ending with a link is never continued.
 */
export function rejoin(lines: readonly string[]): string[] {
  const width = Math.max(0, ...lines.map((line) => line.length));
  const paragraphs: string[] = [];
  let previous = "";
  for (const line of lines) {
    if (paragraphs.length > 0 && wraps(previous, line, width)) {
      paragraphs[paragraphs.length - 1] += ` ${line}`;
    } else {
      paragraphs.push(line);
    }
    previous = line;
  }
  return paragraphs;
}

/** Whether `line` carries on from `previous`, which the layout wrapped. */
function wraps(previous: string, line: string, width: number): boolean {
  if (ENDS_WITH_LINK.test(previous)) return false;
  if (CONTINUES.test(line)) return true;
  return (
    previous.length >= width * WRAPPED_WIDTH &&
    !ENDS_A_LINE.test(previous) &&
    !LIST_ITEM.test(line)
  );
}

/** What reading the agendas needs: the archived PDF fetch. */
export interface AgendaReader {
  fetchPdfText(
    url: string,
    options: {
      archive: { regionId: string; dataType: string; executionId?: string };
    },
  ): Promise<{ text: string; sourceVersionId?: string }>;
}

/**
 * Read each upcoming meeting's agenda for its public-comment passage, in
 * place. Returns a warning for each agenda that couldn't be read or no
 * longer holds the passage, so a change is reported rather than served:
 *
 * - read, with the passage: `publicComment` is set;
 * - read, without it: `publicComment` is null, so instructions that were
 *   there before aren't kept as if current;
 * - not read (a failed fetch): left unset, and the meeting keeps what it had.
 */
export async function readPublicComment(
  meetings: Meeting[],
  config: PublicCommentConfig,
  reader: AgendaReader,
  context: { regionId: string; executionId?: string; now?: Date },
): Promise<string[]> {
  const now = context.now ?? new Date();
  const upcoming = meetings
    .filter(
      (meeting) =>
        meeting.agendaUrl !== undefined &&
        meeting.agendaUrl !== "" &&
        new Date(meeting.scheduledAt) >= now,
    )
    .sort(
      (a, b) =>
        new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime(),
    )
    .slice(0, MAX_AGENDAS_PER_RUN);
  const warnings: string[] = [];
  for (const meeting of upcoming) {
    const warning = await readOne(meeting, config, reader, context);
    if (warning) warnings.push(warning);
  }
  return warnings;
}

/** One meeting's agenda: its passage set, or a warning. */
async function readOne(
  meeting: Meeting,
  config: PublicCommentConfig,
  reader: AgendaReader,
  context: { regionId: string; executionId?: string },
): Promise<string | null> {
  let fetched: { text: string; sourceVersionId?: string };
  try {
    fetched = await reader.fetchPdfText(meeting.agendaUrl as string, {
      archive: {
        regionId: context.regionId,
        dataType: "meetings",
        ...(context.executionId && { executionId: context.executionId }),
      },
    });
  } catch (error) {
    return `Public comment: the agenda for "${meeting.title}" couldn't be read (${(error as Error).message}); its instructions are unchanged`;
  }
  const text = agendaPassage(fetched.text, config);
  if (text === null) {
    meeting.publicComment = null;
    return `Public comment: the agenda for "${meeting.title}" has no "${config.from}" … "${config.to}" passage; no instructions are shown for it`;
  }
  const passage: AgendaPassage = {
    text,
    retrievedAt: new Date(),
    ...(fetched.sourceVersionId && {
      sourceVersionId: fetched.sourceVersionId,
    }),
  };
  meeting.publicComment = passage;
  return null;
}
