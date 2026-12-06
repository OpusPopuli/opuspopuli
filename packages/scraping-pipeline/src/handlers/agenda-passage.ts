import type {
  AgendaPassage,
  DataSourceConfig,
  ExtractionResult,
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

/**
 * A numbered or lettered item starts its own line: "2. LISTEN AND
 * PARTICIPATE", "a. By email".
 */
const LIST_ITEM = /^(?:\d+|[a-z])\.\s/;

/** A line that ends a sentence or introduces what follows. */
const ENDS_A_LINE = /[.:]$/;

/** A line ending with a link. */
const ENDS_WITH_LINK = /https?:\/\/\S+$/;

/** A line that holds a link: not the width a paragraph wraps at. */
const HAS_LINK = /https?:\/\//;

/** A line starting in lower case continues a sentence, unless it's a link. */
const CONTINUES = /^(?!https?:\/\/)[a-z]/;

/** One unbroken run: the rest of a link the layout wrapped. */
const LINK_TAIL = /^\S+$/;

/**
 * The patterns of lines to drop. Throws on one that doesn't compile, which
 * the caller reports once for the run.
 */
export function dropPatterns(config: PublicCommentConfig): RegExp[] {
  return (config.dropLines ?? []).map(
    (pattern) => new RegExp(`^(?:${pattern})$`),
  );
}

/**
 * The passage between `from` (kept) and `to` (not kept), or null when
 * either label is missing or the passage is implausibly long. A changed
 * agenda is then reported, not guessed at.
 */
export function agendaPassage(
  text: string,
  config: PublicCommentConfig,
  drop: readonly RegExp[] = dropPatterns(config),
): string | null {
  const start = text.indexOf(config.from);
  if (start < 0) return null;
  const end = text.indexOf(config.to, start + config.from.length);
  if (end < 0) return null;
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
 * The passage's paragraphs. A line joins the one before it when:
 *
 * - the one before ended with a link and this is one unbroken run, the
 *   rest of that link (joined with no space);
 * - it starts in lower case, a sentence carried over;
 * - the one before ran the width of the page and ended mid-sentence.
 *
 * A numbered or lettered item always starts its own line. The width is the
 * longest line without a link, since a link runs as long as it runs.
 */
export function rejoin(lines: readonly string[]): string[] {
  const width = Math.max(
    0,
    ...lines.filter((line) => !HAS_LINK.test(line)).map((l) => l.length),
  );
  const paragraphs: string[] = [];
  let previous = "";
  for (const line of lines) {
    const join = paragraphs.length > 0 ? joinOf(previous, line, width) : null;
    if (join === null) {
      paragraphs.push(line);
    } else {
      paragraphs[paragraphs.length - 1] += `${join}${line}`;
    }
    previous = line;
  }
  return paragraphs;
}

/**
 * How `line` carries on from `previous`: "" for the rest of a link, " " for
 * a wrapped sentence, or null when it starts a paragraph of its own.
 */
function joinOf(previous: string, line: string, width: number): string | null {
  if (LIST_ITEM.test(line)) return null;
  if (ENDS_WITH_LINK.test(previous)) {
    return LINK_TAIL.test(line) && !ENDS_A_LINE.test(line) ? "" : null;
  }
  if (CONTINUES.test(line)) return " ";
  const wrapped =
    previous.length >= width * WRAPPED_WIDTH && !ENDS_A_LINE.test(previous);
  return wrapped ? " " : null;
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

interface ReadContext {
  regionId: string;
  executionId?: string;
  now?: Date;
}

/**
 * A meetings source's result with each upcoming meeting's public-comment
 * passage read from its agenda (#1495), and a warning on the run for each
 * agenda that couldn't be read or no longer holds the passage. Any other
 * source, or a run that failed, is returned as it was.
 */
export async function withPublicComment<T>(
  source: DataSourceConfig,
  result: ExtractionResult<T>,
  reader: AgendaReader,
  context: ReadContext,
): Promise<ExtractionResult<T>> {
  const config = source.publicComment;
  if (!config || source.dataType !== "meetings" || !result.success) {
    return result;
  }
  const warnings = await readPublicComment(
    result.items as unknown as Meeting[],
    config,
    reader,
    {
      ...context,
      ...(result.executionId && { executionId: result.executionId }),
    },
  );
  return { ...result, warnings: [...result.warnings, ...warnings] };
}

/**
 * Read each upcoming meeting's agenda for its public-comment passage, in
 * place, returning a warning for each that couldn't be shown:
 *
 * - read, with the passage: `publicComment` is set;
 * - read without it, or not readable: `publicComment` is null. Instructions
 *   that can't be confirmed from this meeting's agenda aren't kept, since
 *   last week's webinar ID cited to this week's agenda would be wrong;
 * - not upcoming, or no agenda: left unset.
 *
 * A drop pattern that doesn't compile is one warning, and no agenda is read.
 */
export async function readPublicComment(
  meetings: Meeting[],
  config: PublicCommentConfig,
  reader: AgendaReader,
  context: ReadContext,
): Promise<string[]> {
  let drop: RegExp[];
  try {
    drop = dropPatterns(config);
  } catch (error) {
    return [
      `Public comment: a dropLines pattern doesn't compile (${(error as Error).message}); no agendas were read`,
    ];
  }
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
    const warning = await readOne(meeting, config, drop, reader, {
      ...context,
      now,
    });
    if (warning) warnings.push(warning);
  }
  return warnings;
}

/** One meeting's agenda: its passage set, or cleared with a warning. */
async function readOne(
  meeting: Meeting,
  config: PublicCommentConfig,
  drop: readonly RegExp[],
  reader: AgendaReader,
  context: ReadContext & { now: Date },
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
    meeting.publicComment = null;
    return `Public comment: the agenda for "${meeting.title}" couldn't be read (${(error as Error).message}); no instructions are shown for it`;
  }
  const text = agendaPassage(fetched.text, config, drop);
  if (text === null) {
    meeting.publicComment = null;
    return `Public comment: the agenda for "${meeting.title}" has no "${config.from}" … "${config.to}" passage; no instructions are shown for it`;
  }
  const passage: AgendaPassage = {
    text,
    retrievedAt: context.now,
    ...(fetched.sourceVersionId && {
      sourceVersionId: fetched.sourceVersionId,
    }),
  };
  meeting.publicComment = passage;
  return null;
}
