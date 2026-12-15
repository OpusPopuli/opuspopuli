import { Injectable, Logger } from "@nestjs/common";
import {
  ChatMessage,
  CircuitBreakerHealth,
  CircuitBreakerManager,
  createCircuitBreaker,
  DEFAULT_CIRCUIT_CONFIGS,
  GenerateOptions,
  GenerateResult,
  ILLMProvider,
  LLMError,
  manifestDigestFromTags,
  PromptTooLargeError,
  weightsDigestFromModelfile,
  type LlmPhaseDurations,
  type OllamaTagsResponse,
} from "@opuspopuli/common";
import {
  HostMemoryUnavailableError,
  type HostGateDecision,
  type HostMemoryGate,
} from "./host-memory-gate.js";

/**
 * Total tokens for a call, from Ollama's separate prompt/completion counts.
 *
 * Returns undefined when Ollama reported neither, so "no telemetry" stays
 * distinguishable from "a call that genuinely used zero tokens" — recording a
 * spurious 0 would quietly understate spend in exactly the aggregate queries
 * this instrumentation exists to answer.
 */
/**
 * Characters per token used only to ESTIMATE how much prompt we sent.
 *
 * Deliberately coarse. Real tokenizers differ by 20-50% across model families
 * — measured on the same bill, one model reported 149% of this estimate and
 * another 84% — so this can never be a precise check. It does not need to be:
 * the failure it catches is an order of magnitude away, not a few percent.
 */
export const CHARS_PER_TOKEN_ESTIMATE = 4;

/**
 * Below this share of the estimated prompt, assume the prompt was cut.
 *
 * Measured 2026-09-23 across 15 bill runs: genuine full reads landed between
 * 84% and 149% of the estimate, while two truncated runs landed at **15%**.
 * Nothing observed sits between 15% and 84%, so 0.5 separates them with a
 * wide margin in both directions — it will not fire on a tokenizer that
 * merely disagrees, and it cannot miss a `num_ctx` cut.
 */
export const MIN_PROMPT_COVERAGE = 0.5;

/**
 * Margin on the chars/4 estimate when deciding, BEFORE a call, whether a
 * prompt fits (#1429).
 *
 * The estimate undershoots in the direction that matters: SB 105 estimated
 * 132,961 tokens and was 145,501 on nemotron, 9% short. 1.15 covers that with
 * room. A prompt is refused only when its caller asked for refusal
 * ({@link GenerateOptions.refuseIfPromptExceedsContext}).
 */
export const PROMPT_SIZE_SAFETY_FACTOR = 1.15;

/**
 * A prompt whose estimate is below this share of the window cannot have
 * overflowed it, so the overflow fingerprint does not apply (see
 * {@link detectPromptTruncation}).
 */
const OVERFLOW_MIN_ESTIMATE_SHARE = 0.6;

/** Ollama's output reservation when a caller sets no `maxTokens`. */
const DEFAULT_NUM_PREDICT = 512;

/**
 * Tokens llama.cpp reports reading when a prompt overflows `num_ctx`: half the
 * window plus two (#1429). Measured on SB 105: 32,768 → 16,386 and
 * 131,072 → 65,538. An exact match is a cut input whatever the ratio to the
 * estimate says, which is the case `MIN_PROMPT_COVERAGE` misses: a bill a
 * little over the window reads at ~53% of the estimate and passes the ratio.
 */
export function overflowFingerprint(contextTokens: number): number {
  return Math.floor(contextTokens / 2) + 2;
}

/**
 * Throw {@link PromptTooLargeError} when the caller asked for refusal and the
 * prompt plus its output reservation will not fit the window.
 *
 * Exported because the lane queue runs it on the CALLER's side, before
 * enqueueing: a typed error does not survive Redis, so a refusal made by the
 * consumer would reach the caller as a generic failure.
 */
export function assertPromptFits(
  promptChars: number,
  options: GenerateOptions | undefined,
  contextTokens: number | undefined,
): void {
  if (!options?.refuseIfPromptExceedsContext || !contextTokens) return;
  const estimatedTokens = Math.ceil(
    (promptChars / CHARS_PER_TOKEN_ESTIMATE) * PROMPT_SIZE_SAFETY_FACTOR,
  );
  const maxTokens = options.maxTokens || DEFAULT_NUM_PREDICT;
  if (estimatedTokens + maxTokens > contextTokens) {
    throw new PromptTooLargeError(estimatedTokens, contextTokens, maxTokens);
  }
}

/**
 * Did the model read materially less than we sent it?
 *
 * Ollama enforces `num_ctx` by silently truncating the prompt: no error, no
 * flag, and a well-formed answer about the part it read. On a 451 KB bill two
 * models reported `prompt_eval_count = 16386` — the 16,384 window plus two —
 * against ~112,000 tokens of input, and both returned valid JSON describing
 * the first 15% of the document. Output that is wrong in this way is worse
 * than output that fails, because nothing downstream can tell.
 *
 * Two tests, either sufficient: the coarse ratio, and — when the window is
 * known — the exact overflow fingerprint (see {@link overflowFingerprint}).
 */
function detectPromptTruncation(
  promptChars: number | undefined,
  promptEvalCount: number | undefined,
  contextTokens: number | undefined,
): { promptTruncated?: boolean; promptTokensEstimated?: number } {
  if (!promptChars || !promptEvalCount) return {};
  const estimated = Math.ceil(promptChars / CHARS_PER_TOKEN_ESTIMATE);
  // The size floor keeps a prompt that is genuinely ctx/2 + 2 tokens long
  // from being flagged forever: a real overflow sent more than the window,
  // and with measured tokenizer ratios of 0.84-1.49 its estimate is always
  // above ~0.67 of it.
  const overflowed =
    !!contextTokens &&
    estimated > contextTokens * OVERFLOW_MIN_ESTIMATE_SHARE &&
    promptEvalCount === overflowFingerprint(contextTokens);
  return {
    promptTokensEstimated: estimated,
    promptTruncated:
      overflowed || promptEvalCount < estimated * MIN_PROMPT_COVERAGE,
  };
}

/**
 * Map Ollama's usage fields onto the GenerateResult telemetry shape.
 *
 * One place on purpose: the generate and chat paths return identical
 * telemetry, and two hand-maintained copies is how the input count went
 * unread in one of them for months.
 */
function tokenTelemetry(
  data: {
    eval_count?: number;
    prompt_eval_count?: number;
    done?: boolean;
    done_reason?: string;
  },
  promptChars: number | undefined,
  contextTokens: number | undefined,
): {
  tokensUsed?: number;
  tokensIn?: number;
  tokensOut?: number;
  finishReason: "stop" | "length";
  promptTruncated?: boolean;
  promptTokensEstimated?: number;
} {
  return {
    tokensUsed: sumTokens(data.prompt_eval_count, data.eval_count),
    tokensIn: data.prompt_eval_count || undefined,
    tokensOut: data.eval_count || undefined,
    finishReason: mapFinishReason(data.done, data.done_reason),
    ...detectPromptTruncation(
      promptChars,
      data.prompt_eval_count,
      contextTokens,
    ),
  };
}

/** Ollama reports every duration in nanoseconds. */
const NS_PER_SECOND = 1e9;

/**
 * Read the per-phase durations Ollama returns and convert them to seconds
 * (M2, `docs/plans/ingestion-resource-lanes.md` §2).
 *
 * These were already on the wire and discarded — `eval_duration` was read
 * only to compute a tok/s figure for a log line, and the other two not at
 * all. Total latency cannot distinguish a cold model load from a slow
 * prompt from a long generation, and the plan's Gate 0 turns on exactly
 * that distinction: summed, these give GPU busy time, and against wall
 * clock, the GPU idle fraction.
 *
 * In the same place as {@link tokenTelemetry}, for the reason that function
 * records: the generate and chat paths must return identical telemetry, and
 * two hand-maintained copies is how the input token count went unread in one
 * of them for months.
 *
 * A missing field stays missing rather than becoming 0 — "not reported" and
 * "zero" are different claims, and a zero `load_duration` is the useful one
 * (the model was already resident).
 */
function phaseTelemetry(data: {
  load_duration?: number;
  prompt_eval_duration?: number;
  eval_duration?: number;
}): { phases?: LlmPhaseDurations } {
  const seconds = (ns: number | undefined): number | undefined =>
    typeof ns === "number" && Number.isFinite(ns) && ns >= 0
      ? ns / NS_PER_SECOND
      : undefined;

  const phases: LlmPhaseDurations = {
    loadSeconds: seconds(data.load_duration),
    prefillSeconds: seconds(data.prompt_eval_duration),
    decodeSeconds: seconds(data.eval_duration),
  };

  // Omit the field entirely when the provider reported nothing, so a
  // consumer can tell "this build does not report phases" from "every phase
  // took zero time".
  return Object.values(phases).every((v) => v === undefined) ? {} : { phases };
}

/**
 * Ollama reports WHY it stopped in `done_reason`; `done` only says THAT it
 * stopped (opuspopuli#1085).
 *
 * The previous mapping was `data.done ? "stop" : "length"`, which cannot ever
 * return "length" on a non-streaming call — `done` is true whenever generation
 * completed, including when it completed because it hit `num_predict`. So
 * every caller was told "the model finished on its own", always.
 *
 * That is not a cosmetic bug. Two proposition analyses failed for months
 * against a 2000-token output budget; the failure looked like a model
 * ignoring the JSON format, because the one field that would have said
 * "truncated" reported "stop". Raising the budget fixed both immediately.
 *
 * `done_reason` is absent on older Ollama builds, so fall back to the old
 * behaviour rather than guessing "length" — a wrong "truncated" verdict sends
 * the next reader hunting a budget that was never the problem.
 */
function mapFinishReason(
  done?: boolean,
  doneReason?: string,
): "stop" | "length" {
  if (doneReason === "length") return "length";
  if (doneReason === "stop") return "stop";
  return done ? "stop" : "length";
}

function sumTokens(
  promptTokens?: number,
  completionTokens?: number,
): number | undefined {
  if (promptTokens === undefined && completionTokens === undefined) {
    return undefined;
  }
  return (promptTokens ?? 0) + (completionTokens ?? 0);
}

/**
 * Custom fetch function type for HTTP connection pooling support
 */
export type FetchFunction = (
  url: string | URL,
  options?: RequestInit,
) => Promise<Response>;

/**
 * Ollama configuration
 */
export interface OllamaConfig {
  url: string; // Ollama server URL
  model: string; // Model name (e.g., 'qwen3.5:9b', 'qwen3.5:35b', 'mistral')
  /**
   * Overall request timeout in milliseconds
   * Default: 60000 (60 seconds)
   */
  requestTimeoutMs?: number;
  /**
   * Timeout between streaming chunks in milliseconds
   * Default: 30000 (30 seconds)
   */
  chunkTimeoutMs?: number;
  /**
   * Custom fetch function for HTTP connection pooling
   * If not provided, uses native fetch (which respects global dispatcher)
   */
  fetchFn?: FetchFunction;
  /**
   * Context window to request, in tokens (`num_ctx`).
   *
   * Left unset, Ollama applies the build's own default — and that default
   * differs between builds of the SAME model. Measured 2026-09-23 on a 451 KB
   * bill (~112,878 estimated tokens):
   *
   *     lightning MLX,  unset            107,298 tokens read  (95%)
   *     lightning GGUF, unset             16,386 tokens read  (15%)
   *     lightning GGUF, num_ctx 32768     16,386 tokens read  (15%)
   *     lightning GGUF, num_ctx 131072   107,298 tokens read  (95%)
   *
   * Note the third row: a plausible value is not a safe one, and being wrong
   * is SILENT — the model returns well-formed output describing the fragment
   * it read. `promptTruncated` on the result detects the condition; this is
   * how a deployment avoids it.
   *
   * ## Overflow costs HALF the window, not the excess
   *
   * Measured 2026-09-25 on SB 105 (531,841 chars, 145,501 real tokens), same
   * model, only `num_ctx` varied:
   *
   *     num_ctx 32,768    ->  16,386 read   (32,768 / 2 + 2)
   *     num_ctx 131,072   ->  65,538 read   (131,072 / 2 + 2)
   *     num_ctx 262,144   -> 145,501 read   (the whole document)
   *
   * When the prompt EXCEEDS the window, llama.cpp discards half the KV cache
   * rather than reading as much as fits, so the effective capacity collapses to
   * `num_ctx / 2`. Being 10% short does not cost 10% — it costs 55%.
   *
   * This retrofits every earlier measurement: AB 1830 needs 107,298 tokens,
   * which FITS inside 131,072, so it read all of it; at 32,768 it overflowed and
   * gave 16,386. Same rule throughout.
   *
   * Two consequences for setting this number:
   *
   *   - It must EXCEED the largest document, not approximate it. 131,072 is not
   *     enough for the CA bill corpus: SB 105 alone needs 145,501.
   *   - Do not size it from a chars/4 estimate. That estimate UNDERSHOT SB 105 by
   *     9% (132,961 estimated vs 145,501 actual), i.e. in the direction that
   *     causes this failure.
   *
   * And note `MIN_PROMPT_COVERAGE` is marginal against this mode: 65,538 of
   * 132,961 estimated is 49%, tripping the 0.5 threshold by one point. A document
   * overflowing a larger window lands ABOVE 50% and passes silently. The
   * threshold was calibrated on 15% truncations, not on half-window overflow.
   * So when this window is set, the provider also flags the exact overflow
   * count (`overflowFingerprint`, #1429), and a caller can ask for an oversized
   * prompt to be refused before the call (`refuseIfPromptExceedsContext`).
   *
   * An earlier revision of this provider sized the window per call. That was
   * reverted: at the 6.6K-token civics prompts it was tested on, `num_ctx`
   * measurably changed nothing (three seeds, both arms identical), and the
   * inference did not survive repetition. It matters at 112K, not at 6.6K, so
   * this is an explicit deployment setting rather than a computed one.
   */
  contextTokens?: number;
  /**
   * Asked before any call that would load the model
   * (`docs/plans/gpu-lane-host-memory-gate.md`). Unset or null means no gate.
   */
  hostGate?: HostMemoryGate | null;
}

/**
 * Default timeout values
 */
const DEFAULT_REQUEST_TIMEOUT_MS = 60000; // 60 seconds
const DEFAULT_CHUNK_TIMEOUT_MS = 30000; // 30 seconds

/**
 * Ollama LLM Provider (OSS, Local)
 *
 * Uses Ollama for local LLM inference with full privacy.
 * Runs models entirely on your machine with GPU acceleration.
 *
 * Setup:
 * 1. Install Ollama: https://ollama.ai
 * 2. Pull a model: ollama pull qwen3.5:9b
 * 3. Run server: ollama serve (default port 11434)
 *
 * Recommended Models:
 * - qwen3.5:9b (9B) - Dev default, 256K context, Apache 2.0
 * - qwen3.5:35b (35B) - Prod default, 256K context, Apache 2.0
 * - mistral (7B) - Alternative, excellent JSON output
 *
 * Pros:
 * - 100% local (no API calls, full privacy)
 * - GPU acceleration (fast on decent hardware)
 * - Free (no API costs)
 * - Many models available
 * - Native streaming support
 *
 * Cons:
 * - Requires local GPU for good performance
 * - Need to download models (GBs)
 * - Slower than cloud APIs on CPU-only
 */
@Injectable()
export class OllamaLLMProvider implements ILLMProvider {
  private readonly logger = new Logger(OllamaLLMProvider.name);
  private readonly circuitBreaker: CircuitBreakerManager;
  private readonly requestTimeoutMs: number;
  private readonly contextTokens?: number;
  private readonly chunkTimeoutMs: number;
  private readonly fetchFn: FetchFunction;

  constructor(private readonly config: OllamaConfig) {
    // Initialize timeout values from config or defaults
    this.contextTokens = config.contextTokens;
    this.requestTimeoutMs =
      config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.chunkTimeoutMs = config.chunkTimeoutMs ?? DEFAULT_CHUNK_TIMEOUT_MS;

    // Use custom fetch function if provided, otherwise use native fetch
    // Native fetch respects global dispatcher set via setGlobalHttpPool()
    this.fetchFn = config.fetchFn ?? fetch;

    this.logger.log(
      `Ollama LLM provider initialized: ${config.model} at ${config.url} ` +
        `(request timeout: ${this.requestTimeoutMs}ms, chunk timeout: ${this.chunkTimeoutMs}ms)`,
    );

    // Initialize circuit breaker for Ollama calls
    this.circuitBreaker = createCircuitBreaker(DEFAULT_CIRCUIT_CONFIGS.ollama);

    // Log circuit state changes
    this.circuitBreaker.addListener((event) => {
      switch (event) {
        case "break":
          this.logger.warn(
            `Circuit breaker OPENED for Ollama - service unavailable`,
          );
          break;
        case "reset":
          this.logger.log(
            `Circuit breaker RESET for Ollama - service recovered`,
          );
          break;
        case "half_open":
          this.logger.log(
            `Circuit breaker HALF-OPEN for Ollama - testing recovery`,
          );
          break;
      }
    });
  }

  getName(): string {
    return "Ollama";
  }

  getModelName(): string {
    return this.config.model;
  }

  /**
   * Content digest of the weights behind `config.model` — the sha256 of the
   * GGUF blob, as bare hex (#1591).
   *
   * Read from the `/api/show` modelfile, whose `FROM` line names the weights
   * blob (Ollama names every blob by its own sha256). NOT the `/api/tags`
   * digest: that hashes Ollama's manifest, which changed under an unchanged
   * GGUF between our pull and the registry's copy, and which no reader can
   * check against the weights file. When the blob cannot be found the answer
   * is unknown — never the manifest digest instead.
   *
   * An ANSWER is resolved at most once per process: the weights behind a tag
   * can only change via `ollama pull`, which does not happen mid-run, and
   * paying an HTTP round-trip per generation to learn a value that cannot
   * move would be a poor trade. A failed lookup is NOT an answer and is
   * retried next call — the region-worker asks at boot (#1591), when Ollama
   * may still be starting, and one blip there must not record "unknown" for
   * the life of the process.
   *
   * Returns `undefined` rather than throwing. A provenance stamp is not worth
   * failing a generation over — the caller records "unknown", which is an
   * honest statement, where a thrown error would lose the output entirely.
   */
  private modelDigest: string | undefined | null = null;

  async getModelDigest(): Promise<string | undefined> {
    if (this.modelDigest !== null) return this.modelDigest;

    try {
      const body = await this.ollamaJson<{ modelfile?: unknown }>(
        "/api/show",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model: this.config.model }),
        },
        "getModelDigest",
      );
      this.modelDigest = weightsDigestFromModelfile(body.modelfile);
      if (!this.modelDigest) {
        this.logger.warn(
          `No weights blob in the modelfile of ${this.config.model}; ` +
            `provenance will record its digest as unknown`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `Could not resolve model digest for ${this.config.model}; ` +
          `provenance will record it as unknown: ${(error as Error).message}`,
      );
      return undefined;
    }

    return this.modelDigest;
  }

  /**
   * LEGACY: the `/api/tags` manifest digest, which rows recorded as their
   * model digest before #1591. Read only by the one-time relabel that moves
   * those rows to the weights digest — see `ILLMProvider.getManifestDigest`.
   * Not cached: it is asked once, at startup.
   */
  async getManifestDigest(): Promise<string | undefined> {
    try {
      const body = await this.ollamaJson<OllamaTagsResponse>(
        "/api/tags",
        { method: "GET" },
        "getManifestDigest",
      );
      return manifestDigestFromTags(body, this.config.model);
    } catch (error) {
      this.logger.warn(
        `Could not resolve the manifest digest for ${this.config.model}: ` +
          `${(error as Error).message}`,
      );
      return undefined;
    }
  }

  /** GET/POST an Ollama metadata endpoint and parse its JSON; throws on a non-2xx. */
  private async ollamaJson<T>(
    path: string,
    init: RequestInit,
    operation: string,
  ): Promise<T> {
    const response = await this.fetchWithTimeout(
      `${this.config.url}${path}`,
      init,
      this.requestTimeoutMs,
      operation,
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as T;
  }

  /**
   * Execute a fetch with an AbortController timeout, mapping AbortErrors
   * to a LLMError. Shared by generate() and chat() to avoid duplicating
   * the identical controller/timeout/clearTimeout block.
   */
  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number,
    operation: string,
  ): Promise<Response> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await this.fetchFn(url, {
        ...init,
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      return response;
    } catch (error) {
      clearTimeout(timeoutId);
      if (error instanceof Error && error.name === "AbortError") {
        this.logger.error(`Ollama ${operation} timed out after ${timeoutMs}ms`);
        throw new LLMError(
          this.getName(),
          operation,
          new Error(
            `Request timed out after ${timeoutMs}ms. Is Ollama running? Try: ollama serve`,
          ),
        );
      }
      throw error;
    }
  }

  async generate(
    prompt: string,
    options?: GenerateOptions,
  ): Promise<GenerateResult> {
    // Per-call timeout override (e.g., civics-glossary needs 20+
    // min where bio gen needs 2; see GenerateOptions.requestTimeoutMs).
    // Falls back to the constructor-configured default. Hoisted out
    // of the try so the AbortError catch can reference it for the
    // logged + thrown error message.
    const effectiveTimeoutMs =
      options?.requestTimeoutMs ?? this.requestTimeoutMs;

    // Before the host gate and the breaker: a refused prompt reached neither.
    assertPromptFits(prompt.length, options, this.contextTokens);
    await this.admit("generate");
    // Wrap the call with circuit breaker protection
    const call = this.circuitBreaker.execute(async () => {
      try {
        this.logger.log(
          `Generating completion with Ollama/${this.config.model} (${prompt.length} chars, timeout ${effectiveTimeoutMs}ms)`,
        );

        const response = await this.fetchWithTimeout(
          `${this.config.url}/api/generate`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              model: this.config.model,
              prompt,
              stream: false,
              think: options?.think ?? false,
              options: this.samplingOptions(options),
            }),
          },
          effectiveTimeoutMs,
          "generate",
        );

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}: ${await response.text()}`);
        }

        const data = (await response.json()) as {
          response?: string;
          eval_count?: number;
          // Ollama reports prompt tokens separately and always has — this
          // was simply never read, so every stored `tokens_in` is NULL.
          prompt_eval_count?: number;
          // All three are nanoseconds, and all three were on the wire
          // already — `eval_duration` fed a log line and the other two were
          // dropped. See `phaseTelemetry`.
          load_duration?: number; // model load; ~0 when already resident
          prompt_eval_duration?: number; // prefill
          eval_duration?: number; // decode
          done?: boolean;
          done_reason?: string; // "stop" | "length" — WHY it stopped (#1085)
        };

        // Log generation throughput. Output volume (tokens), not context
        // window or reasoning, is what governs latency here — surfacing
        // tokens + tok/s makes perf regressions visible in one line
        // instead of an ad-hoc benchmark. See #872.
        const tokens = data.eval_count ?? 0;
        const tokPerSec =
          data.eval_duration && data.eval_duration > 0
            ? ((tokens * 1e9) / data.eval_duration).toFixed(1)
            : "n/a";
        this.logger.log(
          `Generated ${data.response?.length || 0} chars ` +
            `(${tokens} tokens, ${tokPerSec} tok/s) with Ollama`,
        );

        const result = {
          text: data.response || "",
          ...tokenTelemetry(data, prompt.length, this.contextTokens),
          ...phaseTelemetry(data),
        };
        this.warnIfPromptTruncated(result, prompt.length);
        return result;
      } catch (error) {
        if (error instanceof LLMError) throw error;
        this.logger.error("Ollama generation failed:", error);
        throw new LLMError(this.getName(), "generate", error as Error);
      }
    });
    return this.releasingOnFailure(call);
  }

  async *generateStream(
    prompt: string,
    options?: GenerateOptions,
  ): AsyncGenerator<string, void, unknown> {
    await this.admit("generateStream");
    const timeoutManager = this.createStreamingTimeoutManager();

    try {
      this.logger.log(`Streaming completion with Ollama/${this.config.model}`);

      // Set overall request timeout
      timeoutManager.startOverallTimeout();

      const response = await this.fetchFn(`${this.config.url}/api/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: timeoutManager.controller.signal,
        body: JSON.stringify({
          model: this.config.model,
          prompt,
          stream: true,
          think: options?.think ?? false,
          options: this.samplingOptions(options),
        }),
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${await response.text()}`);
      }

      yield* this.processStreamResponse(response, timeoutManager);
    } catch (error) {
      timeoutManager.clearAll();
      this.config.hostGate?.release(this.config.url, this.config.model);
      this.handleStreamError(error);
    }
  }

  /**
   * Creates a timeout manager for streaming requests
   */
  private createStreamingTimeoutManager() {
    const controller = new AbortController();
    let overallTimeoutId: ReturnType<typeof setTimeout> | undefined;
    let chunkTimeoutId: ReturnType<typeof setTimeout> | undefined;

    return {
      controller,
      startOverallTimeout: () => {
        overallTimeoutId = setTimeout(() => {
          this.logger.error(
            `Ollama streaming request timed out after ${this.requestTimeoutMs}ms`,
          );
          controller.abort();
        }, this.requestTimeoutMs);
      },
      resetChunkTimeout: () => {
        if (chunkTimeoutId) clearTimeout(chunkTimeoutId);
        chunkTimeoutId = setTimeout(() => {
          this.logger.error(
            `Ollama streaming chunk timed out after ${this.chunkTimeoutMs}ms`,
          );
          controller.abort();
        }, this.chunkTimeoutMs);
      },
      clearAll: () => {
        if (overallTimeoutId) clearTimeout(overallTimeoutId);
        if (chunkTimeoutId) clearTimeout(chunkTimeoutId);
      },
    };
  }

  /**
   * Process streaming response and yield chunks
   */
  private async *processStreamResponse(
    response: Response,
    timeoutManager: ReturnType<typeof this.createStreamingTimeoutManager>,
  ): AsyncGenerator<string, void, unknown> {
    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error("Response body is not readable");
    }

    const decoder = new TextDecoder();
    timeoutManager.resetChunkTimeout();

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        timeoutManager.resetChunkTimeout();
        yield* this.parseStreamChunk(decoder.decode(value));
      }
    } finally {
      timeoutManager.clearAll();
    }
  }

  /**
   * Parse a streaming chunk and yield response tokens
   */
  private *parseStreamChunk(chunk: string): Generator<string, void, unknown> {
    const lines = chunk.split("\n").filter((line) => line.trim());
    for (const line of lines) {
      try {
        const json = JSON.parse(line) as { response?: string };
        if (json.response) {
          yield json.response;
        }
      } catch {
        // Skip malformed JSON lines
      }
    }
  }

  /**
   * The `options` every request carries.
   *
   * One builder rather than three copies — this block was duplicated across
   * the streaming, non-streaming and chat paths, which is how `num_ctx` could
   * have been added to one and missed in the others.
   *
   * `num_ctx` is included only when a deployment sets it. Omitted, Ollama
   * applies the build's own default, which differs between builds of the same
   * model and silently truncates long prompts — see {@link OllamaConfig.contextTokens}.
   */
  private samplingOptions(options?: GenerateOptions): Record<string, unknown> {
    return {
      // `||` throughout, which is what all three copies used. `??` would be
      // the better rule — it honours an explicit `temperature: 0` instead of
      // turning determinism into 0.7 — but changing it here would make a
      // de-duplication commit silently alter sampling on three paths at once.
      // Behaviour-preserving now; worth fixing deliberately, on its own.
      num_predict: options?.maxTokens || 512,
      temperature: options?.temperature || 0.7,
      top_p: options?.topP || 0.95,
      top_k: options?.topK || 40,
      // Only when there is something to stop on.
      //
      // The three originals disagreed here, so there is no option that
      // preserves all of them: chat omitted `stop`, generate and stream sent
      // `stop: []`. Omitting is chat's behaviour and the safer one — Ollama
      // merges request options over the model's own, so an explicit `[]`
      // REPLACES a Modelfile's stop list and lets a model run past its
      // end-of-turn inventing a reply. No caller in the repo sets
      // `stopSequences` today, so nothing observable changes either way.
      ...(options?.stopSequences?.length
        ? { stop: options.stopSequences }
        : {}),
      // `!== undefined`, not truthiness: seed 0 is a legitimate seed, and
      // dropping it would silently unpin the one caller who asked for it.
      ...(options?.seed !== undefined ? { seed: options.seed } : {}),
      ...(this.contextTokens ? { num_ctx: this.contextTokens } : {}),
    };
  }

  /**
   * Say so, loudly, when the model read only part of what we sent.
   *
   * At `warn` rather than `debug` because the output is not obviously wrong:
   * it is a fluent, well-formed answer about a fragment. A civic summary that
   * silently describes the first 15% of a bill is exactly what this platform
   * exists not to publish, and this number is the only signal that it did.
   */
  private warnIfPromptTruncated(
    result: {
      promptTruncated?: boolean;
      tokensIn?: number;
      promptTokensEstimated?: number;
    },
    promptChars: number,
  ): void {
    if (!result.promptTruncated) return;
    const pct = result.promptTokensEstimated
      ? Math.round(
          (100 * (result.tokensIn ?? 0)) / result.promptTokensEstimated,
        )
      : 0;
    this.logger.warn(
      `PROMPT TRUNCATED by ${this.config.model}: read ${result.tokensIn} of ` +
        `~${result.promptTokensEstimated} estimated tokens (${pct}%) from ` +
        `${promptChars} characters. The response describes only the part that ` +
        `was read. Raise num_ctx for this model, or chunk the input — do not ` +
        `store this output as a summary of the whole document.`,
    );
  }

  /**
   * Handle streaming errors with appropriate error messages
   */
  private handleStreamError(error: unknown): never {
    if (error instanceof Error && error.name === "AbortError") {
      throw new LLMError(
        this.getName(),
        "generateStream",
        new Error(
          `Streaming request timed out. Is Ollama running? Try: ollama serve`,
        ),
      );
    }

    this.logger.error("Ollama streaming failed:", error);
    throw new LLMError(this.getName(), "generateStream", error as Error);
  }

  async chat(
    messages: ChatMessage[],
    options?: GenerateOptions,
  ): Promise<GenerateResult> {
    assertPromptFits(
      messages.reduce((n, m) => n + m.content.length, 0),
      options,
      this.contextTokens,
    );
    await this.admit("chat");
    // Wrap the call with circuit breaker protection
    const call = this.circuitBreaker.execute(async () => {
      try {
        this.logger.log(
          `Chat completion with Ollama/${this.config.model} (${messages.length} messages)`,
        );

        const response = await this.fetchWithTimeout(
          `${this.config.url}/api/chat`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              model: this.config.model,
              messages: messages.map((msg) => ({
                role: msg.role,
                content: msg.content,
              })),
              stream: false,
              think: options?.think ?? false,
              options: this.samplingOptions(options),
            }),
          },
          this.requestTimeoutMs,
          "chat",
        );

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}: ${await response.text()}`);
        }

        const data = (await response.json()) as {
          message?: { content?: string };
          eval_count?: number;
          prompt_eval_count?: number;
          load_duration?: number; // model load; ~0 when already resident
          prompt_eval_duration?: number; // prefill
          eval_duration?: number; // decode
          done?: boolean;
          done_reason?: string; // "stop" | "length" — WHY it stopped (#1085)
        };

        // Measured over the WHOLE conversation: /api/chat fills the window
        // with every message, so sizing on the last turn alone would miss a cut.
        const chatChars = messages.reduce((n, m) => n + m.content.length, 0);
        const result = {
          text: data.message?.content || "",
          ...tokenTelemetry(data, chatChars, this.contextTokens),
          ...phaseTelemetry(data),
        };
        this.warnIfPromptTruncated(result, chatChars);
        return result;
      } catch (error) {
        if (error instanceof LLMError) throw error;
        this.logger.error("Ollama chat failed:", error);
        throw new LLMError(this.getName(), "chat", error as Error);
      }
    });
    return this.releasingOnFailure(call);
  }

  async isAvailable(): Promise<boolean> {
    try {
      // Check if Ollama server is running and circuit breaker is healthy
      if (!this.circuitBreaker.isHealthy()) {
        return false;
      }
      const response = await this.fetchFn(`${this.config.url}/api/tags`);
      if (!response.ok) return false;
      // Reachable, but not loadable now: callers that ask before a pass, or
      // after a failure (the bill sync's `modelReachable`), read that as "not
      // now". A pass under memory pressure then skips its bills rather than
      // recording each one as failed.
      return (await this.hostDecision()).outcome === "admitted";
    } catch (error) {
      this.logger.error("Ollama availability check failed:", error);
      return false;
    }
  }

  /** What the host gate says about this model now; `admitted` with no gate. */
  private hostDecision(): Promise<HostGateDecision> {
    return this.config.hostGate
      ? this.config.hostGate.check(this.config.url, this.config.model)
      : Promise.resolve({ outcome: "admitted", model: this.config.model });
  }

  /**
   * Run an admitted call, giving its load reservation back if it fails, so
   * a load that never happens doesn't hold other models back.
   */
  private async releasingOnFailure<T>(call: Promise<T>): Promise<T> {
    try {
      return await call;
    } catch (error) {
      this.config.hostGate?.release(this.config.url, this.config.model);
      throw error;
    }
  }

  /**
   * Throw, before the circuit breaker, when the gate says the host has no
   * room to load the model. Outside the breaker on purpose: a full host is
   * not a failing Ollama, and must not open the circuit for calls to a model
   * that is already loaded.
   */
  private async admit(operation: string): Promise<void> {
    const { outcome, ...detail } = await this.hostDecision();
    if (outcome === "admitted") return;
    throw new HostMemoryUnavailableError(
      this.getName(),
      operation,
      outcome,
      detail,
    );
  }

  /**
   * Get circuit breaker health status
   */
  getCircuitBreakerHealth(): CircuitBreakerHealth {
    return this.circuitBreaker.getHealth();
  }
}
