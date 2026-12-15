/**
 * LLM (Language Model) Types and Interfaces
 *
 * Strategy Pattern for language model inference.
 * Supports swapping between Ollama (Qwen 3.5), llama.cpp, etc.
 */

/**
 * Chat message for multi-turn conversations
 */
export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/**
 * Generation options for text completion
 */
export interface GenerateOptions {
  maxTokens?: number; // Max tokens to generate
  temperature?: number; // Randomness (0.0 = deterministic, 1.0 = creative)
  topP?: number; // Nucleus sampling threshold
  topK?: number; // Top-K sampling
  stopSequences?: string[]; // Stop generation at these strings
  stream?: boolean; // Stream response token-by-token
  think?: boolean; // Enable model thinking/reasoning (Qwen 3.5). Default: false
  /**
   * Per-call request timeout override in milliseconds. When set,
   * supersedes the provider's constructor-configured timeout for
   * this single `generate()` invocation. Lets caller-side configs
   * tune timeouts per content type (e.g., civics-glossary
   * extraction routinely needs 15-20 min on qwen3.5:9b, while
   * proposition-analysis finishes in 2 min on the same hardware —
   * a single global default doesn't fit both well).
   */
  requestTimeoutMs?: number;
  /**
   * Sampling seed. Same prompt + same model + same seed = same output.
   *
   * Unset, generation varies run to run even at `temperature: 0.1`, and that
   * variance is not academic: two identical civics syncs on 2026-09-24
   * disagreed about two pages — one extracted 10,871 bytes where the other
   * returned nothing, and vice versa. An extraction pipeline whose output
   * flips between runs cannot be regression-tested, and a prompt change
   * measured against one run measures the noise as well as the change.
   *
   * The trade-off is real and worth stating: a pinned seed makes a failing
   * page fail identically on retry, where variance gives it another chance.
   * That is the right default here anyway — this platform persists
   * `promptHash` and `promptVersion` so an output can be traced to what
   * produced it, and a seed is the remaining variable in that chain.
   */
  seed?: number;
  /**
   * Refuse, before any model call, a prompt that will not fit the provider's
   * context window (#1429). Throws {@link PromptTooLargeError}.
   *
   * Opt-in because the size check is an estimate, and a refusal costs a
   * caller its output. A caller that would discard a partial read anyway
   * (a bill summary, which counts as current once stored) should set it:
   * when a prompt overflows `num_ctx`, Ollama reads HALF the window and
   * answers fluently about that fragment, so the call is wasted GPU time at
   * best. Applies to `generate` and `chat`, not to streams. Has no effect when
   * the provider's window is unknown.
   */
  refuseIfPromptExceedsContext?: boolean;
}

/**
 * Generation result
 */
/**
 * Where an inference request's wall time actually went (M2,
 * `docs/plans/ingestion-resource-lanes.md` §2).
 *
 * Ollama reports these on every non-streaming response and the provider read
 * none of them, so the only timing anyone had was total latency — which
 * cannot tell a cold model load from a slow prompt from a long generation.
 * All three are needed to answer the questions the plan turns on:
 *
 *   - **GPU busy time** is the sum of these over a run. Divided by wall
 *     clock it gives the GPU idle fraction, which is Gate 0's exit metric —
 *     and it comes from the application, so it needs no host GPU exporter,
 *     no root and no third-party agent to licence-check.
 *   - **Prefill versus decode** decides whether overlapping stages is worth
 *     anything. D12.6 expects prefill to dominate for extraction-shaped
 *     work, where input outweighs output by an order of magnitude.
 *   - **Load time** is non-zero only when the model was not resident, so a
 *     rising count of non-zero loads is models thrashing — the thing lane
 *     affinity exists to stop (measured 2m17s → 11m46s when two models
 *     interleave on one host).
 *
 * Seconds, because that is Prometheus's convention and the metric derived
 * from these is `llm_request_duration_seconds`. Ollama's own fields are
 * nanoseconds.
 *
 * Every field is optional: older Ollama builds omit them, and a provider
 * that is not Ollama has no equivalent. Absent means "not reported", which
 * is not the same as zero — a zero `load` is the useful signal that the
 * model was already resident.
 */
export interface LlmPhaseDurations {
  /** Model load. Absent or 0 when the model was already resident. */
  loadSeconds?: number;
  /** Prompt evaluation — "prefill". */
  prefillSeconds?: number;
  /** Token generation — "decode". */
  decodeSeconds?: number;
}

export interface GenerateResult {
  text: string;
  /**
   * Total tokens billed for this call — input plus output.
   *
   * Kept as the headline number because cost gates work on the sum. Prefer
   * `tokensIn` / `tokensOut` when attributing spend: for extraction-shaped
   * workloads input dominates output by an order of magnitude or more, so a
   * total alone tells you almost nothing about where the cost went.
   */
  tokensUsed?: number;
  /**
   * Prompt (input) tokens.
   *
   * Previously discarded entirely. Every relevance cache row in production
   * has a NULL `tokens_in`, which made it impossible to answer what
   * inference actually costs — the recorded figures covered only the small
   * half of each call.
   */
  tokensIn?: number;
  /** Completion (output) tokens. */
  tokensOut?: number;
  finishReason?: "stop" | "length" | "error";
  /**
   * Per-phase timings, where the provider reports them.
   *
   * See {@link LlmPhaseDurations} — this is what makes the GPU idle
   * fraction measurable without a host exporter.
   */
  phases?: LlmPhaseDurations;
  /**
   * True when the model appears to have read only part of the prompt (#1319).
   *
   * Ollama applies `num_ctx` by silently cutting the prompt — no error, no
   * warning, and a perfectly well-formed answer about the fragment it did
   * read. Measured 2026-09-23 on a 451 KB bill: two models reported
   * `prompt_eval_count` of **16,386** against ~112,000 tokens of input — the
   * 16,384 window plus two — and both returned valid JSON summarising the
   * first 15% of the document as though it were the whole thing.
   *
   * That is the most dangerous failure shape this platform has: not an error,
   * not empty output, but a confident summary of a fragment that nothing
   * downstream can distinguish from a complete one.
   */
  promptTruncated?: boolean;
  /**
   * Prompt tokens the caller expected, against which {@link tokensIn} was
   * compared. Rough — tokenizers differ by 20-50% between model families —
   * which is why the detection threshold is deliberately loose.
   */
  promptTokensEstimated?: number;
}

/**
 * Strategy interface for LLM providers
 */
export interface ILLMProvider {
  /**
   * Get the provider name for logging
   */
  getName(): string;

  /**
   * Get the model name/identifier
   */
  getModelName(): string;

  /**
   * Content digest of the weights currently behind `getModelName()`.
   *
   * A tag is not a pin. `ollama pull` can replace the weights behind an
   * unchanged tag, so "which model produced this output" is unanswerable from
   * the name alone — including retrospectively, for outputs already stored
   * (#1281, M1 scope item 5).
   *
   * That is not hypothetical precision: claim anchoring measured 24.8% on
   * `olmo-3:7b-instruct` and 52.9% on `olmo-3.1:32b-instruct` (#1212).
   * Comparisons like that only mean something if the weights behind each tag
   * are identified.
   *
   * Returns `undefined` when the provider cannot determine it. Callers must
   * record that as "unknown" rather than omitting the field — a missing
   * digest and an unrecorded one are different claims.
   *
   * The sha256 of the weights FILE, as bare hex (#1591) — so `shasum -a 256`
   * of the GGUF reproduces it. For Ollama that is the blob the `/api/show`
   * modelfile's `FROM` line names, NOT the `/api/tags` digest: that one
   * hashes Ollama's manifest, which the registry can change while the weights
   * stay the same. See `weightsDigestFromModelfile` in `@opuspopuli/common`.
   */
  getModelDigest(): Promise<string | undefined>;

  /**
   * LEGACY — only for the one-time relabel of rows recorded before #1591.
   *
   * The digest those rows recorded as their model digest: for Ollama, the
   * sha256 of the tag's manifest (`/api/tags`). A row carrying the live
   * manifest digest was made by the weights `getModelDigest()` returns now,
   * because that manifest's model layer IS those weights — so it can be
   * relabelled without regenerating it. Never record this as a digest.
   *
   * Optional: a provider that never recorded anything else omits it.
   * Never throws; undefined when unknown.
   */
  getManifestDigest?(): Promise<string | undefined>;

  /**
   * Generate text completion from a prompt
   */
  generate(prompt: string, options?: GenerateOptions): Promise<GenerateResult>;

  /**
   * Stream text completion token-by-token
   * Returns an async generator that yields tokens as they're generated
   */
  generateStream(
    prompt: string,
    options?: GenerateOptions,
  ): AsyncGenerator<string, void, unknown>;

  /**
   * Chat completion for multi-turn conversations
   * Convenience method that formats messages into a prompt
   */
  chat(
    messages: ChatMessage[],
    options?: GenerateOptions,
  ): Promise<GenerateResult>;

  /**
   * Check if provider is available (for health checks)
   */
  isAvailable(): Promise<boolean>;
}

/**
 * Exception thrown when LLM operations fail
 */
export class LLMError extends Error {
  constructor(
    public provider: string,
    public operation: string,
    public originalError: Error,
  ) {
    super(
      `LLM operation '${operation}' failed in ${provider}: ${originalError.message}`,
    );
    this.name = "LLMError";
  }
}

/**
 * A prompt refused before the model was called, because it would not fit the
 * context window (#1429, {@link GenerateOptions.refuseIfPromptExceedsContext}).
 *
 * Not an {@link LLMError}: nothing failed, and nothing reached the model, its
 * circuit breaker or the host-memory gate. A caller that catches every error
 * as "the model failed" should check for this first. Carries numbers only,
 * never the prompt.
 */
export class PromptTooLargeError extends Error {
  constructor(
    /** Estimated prompt tokens, after the safety margin. */
    public readonly estimatedTokens: number,
    /** The provider's configured `num_ctx`. */
    public readonly contextTokens: number,
    /** Output tokens the caller asked to reserve. */
    public readonly maxTokens: number,
  ) {
    super(
      `Prompt of ~${estimatedTokens} tokens plus ${maxTokens} output tokens ` +
        `does not fit the ${contextTokens}-token context window`,
    );
    this.name = "PromptTooLargeError";
  }
}
