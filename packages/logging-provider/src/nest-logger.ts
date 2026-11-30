import type { LoggerService } from "@nestjs/common";
import { inspect } from "node:util";
import type { StructuredLogger } from "./logger";

/**
 * Nest's `Logger` facade, routed through a StructuredLogger (#1510).
 *
 * Every `new Logger(...)` in a service writes to whatever was installed with
 * `app.useLogger`. Nothing was, so ~186 call sites went to Nest's default
 * ConsoleLogger: no PII redaction, no `LOG_LEVEL`, no JSON in production. The
 * users service logged an email address on every sign-in that way.
 *
 * Nest calls an installed logger with its own argument shape, not
 * StructuredLogger's `(message, context, meta)`:
 *
 *   log(message, ...extra, context)
 *   error(message, stack | Error | undefined, context)
 *
 * This reads that shape the way Nest's ConsoleLogger does, then folds the
 * extras and any stack trace into the one message string. That is
 * deliberate: promtail keeps only `message` from a JSON line
 * (`output: source: message`), so a stack in its own field would never reach
 * Loki, while today it arrives as raw text. In the message, it still does —
 * and it is redacted with everything else.
 */

/** The StructuredLogger methods this writes to. */
export type NestLoggerSink = Pick<
  StructuredLogger,
  "debug" | "log" | "warn" | "error"
>;

interface ParsedCall {
  messages: unknown[];
  context?: string;
  stack?: string;
}

/** As ConsoleLogger.isStackFormat: a first line, then `at file:line:col`. */
const STACK_FORMAT = /^.+\n\s+at .+:\d+:\d+/;

/** A trailing string is the context: Nest's Logger appends it last. */
function splitContext(args: unknown[]): ParsedCall {
  if (args.length <= 1) return { messages: args };
  const last = args.at(-1);
  if (typeof last !== "string") return { messages: args };
  return { messages: args.slice(0, -1), context: last };
}

/** As ConsoleLogger.getContextAndStackAndMessagesToPrint. */
function splitError(args: unknown[]): ParsedCall {
  const second = args[1];
  if (
    args.length === 2 &&
    typeof second === "string" &&
    STACK_FORMAT.test(second)
  ) {
    return { messages: [args[0]], stack: second };
  }
  const { messages, context } = splitContext(args);
  if (messages.length <= 1) return { messages, context };
  const last = messages.at(-1);
  if (last !== undefined && typeof last !== "string") {
    return { messages, context };
  }
  return {
    messages: messages.slice(0, -1),
    context,
    stack: typeof last === "string" ? last : undefined,
  };
}

function render(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) {
    return value.stack ?? `${value.name}: ${value.message}`;
  }
  return inspect(value, { depth: 5, breakLength: Infinity });
}

function toMessage({ messages, stack }: ParsedCall): string {
  const text = messages
    .filter((m) => m !== undefined)
    .map(render)
    .join(" ");
  return stack ? `${text}\n${stack}` : text;
}

type NestLevel = "log" | "warn" | "debug" | "verbose" | "error" | "fatal";
type SinkLevel = "log" | "warn" | "debug";

/**
 * A Nest LoggerService that writes through `sink`. Install it for the whole
 * process with `Logger.overrideLogger(createNestLogger(createLogger(...)))`.
 *
 * The sink's own level (LOG_LEVEL) always applies. Nest's level list — the
 * `logger: ['log', 'warn', 'error']` an app context can be created with —
 * narrows it further, as it does for ConsoleLogger.
 */
export function createNestLogger(sink: NestLoggerSink): LoggerService {
  let enabled: ReadonlySet<string> | null = null;
  const isOn = (level: NestLevel) => enabled === null || enabled.has(level);

  const write =
    (level: NestLevel, to: SinkLevel) =>
    (...args: unknown[]): void => {
      if (!isOn(level)) return;
      const call = splitContext(args);
      sink[to](toMessage(call), call.context);
    };

  const writeError =
    (level: NestLevel) =>
    (...args: unknown[]): void => {
      if (!isOn(level)) return;
      const call = splitError(args);
      sink.error(toMessage(call), undefined, call.context);
    };

  return {
    log: write("log", "log"),
    warn: write("warn", "warn"),
    debug: write("debug", "debug"),
    verbose: write("verbose", "debug"),
    error: writeError("error"),
    fatal: writeError("fatal"),
    setLogLevels: (levels: readonly string[]) => {
      enabled = new Set(levels);
    },
  };
}
