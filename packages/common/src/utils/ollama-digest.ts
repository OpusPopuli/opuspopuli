/**
 * The two sha256 values Ollama can tell us about a model tag (#1591), and
 * which one a recorded "model digest" means.
 *
 * - The **weights digest** — the sha256 of the GGUF blob itself. Ollama names
 *   every blob by its own sha256, and `/api/show` returns a `modelfile` whose
 *   `FROM` line is the path of the weights blob:
 *   `FROM /…/models/blobs/sha256-<64 hex>`. This is what
 *   `ILLMProvider.getModelDigest()` records, because a reader can check it:
 *   `shasum -a 256` of the GGUF matches it.
 *
 * - The **manifest digest** — the `digest` field of `/api/tags`, the sha256 of
 *   Ollama's manifest file. The manifest lists the weights layer, but also
 *   carries metadata the registry can change without touching the weights
 *   (it added `"runner":"llamacpp","format":"gguf"` between our pull of
 *   `nemotron-3.5-lightning:30b-a3b` and 2026-12-14). Everything before #1591
 *   recorded this by mistake. It is read now only to relabel those rows.
 */

/** Ollama has written both `sha256:` and `sha256-` in front of a digest. */
const SHA256_PREFIX = /^sha256[:-]/i;

/** A bare sha256: 64 hex characters. */
const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * The first uncommented `FROM` instruction. `ollama show` emits a commented
 * `# FROM <tag>` hint above it, which `^FROM` does not match.
 */
const FROM_LINE = /^FROM[ \t]+(.+)$/m;

/** A blob path's file name — `sha256-<hex>` — at the end of the line. */
const BLOB_NAME = /(?:^|[\\/])sha256[-:]([0-9a-fA-F]{64})["']?\s*$/;

/**
 * A digest as bare lower-case hex, the form every digest column stores, or
 * undefined for a missing or blank value.
 */
export function normaliseDigest(
  raw: string | null | undefined,
): string | undefined {
  if (typeof raw !== "string") return undefined;
  const hex = raw.trim().replace(SHA256_PREFIX, "").toLowerCase();
  return hex === "" ? undefined : hex;
}

/**
 * The weights digest from an `/api/show` `modelfile`: the blob named by the
 * FIRST `FROM` line.
 *
 * Only the first, and only when it names a blob. A vision model can carry a
 * second reference (the projector) below the weights; and a `FROM` naming a
 * tag rather than a blob identifies no file anyone could hash. Both cases are
 * "unknown", never a guess — and never the manifest digest instead.
 */
export function weightsDigestFromModelfile(
  modelfile: unknown,
): string | undefined {
  if (typeof modelfile !== "string") return undefined;
  const from = FROM_LINE.exec(modelfile)?.[1];
  const blob = from ? BLOB_NAME.exec(from)?.[1] : undefined;
  const hex = normaliseDigest(blob);
  return hex && SHA256_HEX.test(hex) ? hex : undefined;
}

/** `foo` and `foo:latest` are the same model to Ollama; compare them that way. */
export function ollamaTagKey(model: string): string {
  const name = model.trim().toLowerCase();
  return name.includes(":") ? name : `${name}:latest`;
}

/** The shape of `/api/tags` this module reads. */
export interface OllamaTagsResponse {
  models?: Array<{ name?: string; digest?: string }>;
}

/**
 * The LEGACY manifest digest of `model` from an `/api/tags` body, or
 * undefined when it is not listed. Read only to relabel rows recorded before
 * #1591 — never record it as a model digest.
 */
export function manifestDigestFromTags(
  body: OllamaTagsResponse | null | undefined,
  model: string,
): string | undefined {
  const want = ollamaTagKey(model);
  const match = body?.models?.find(
    (m) => typeof m.name === "string" && ollamaTagKey(m.name) === want,
  );
  return normaliseDigest(match?.digest);
}
