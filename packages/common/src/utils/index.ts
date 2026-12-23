export { batchTransaction } from "./batch-transaction.js";
export { htmlToReadableText, type HtmlToTextOptions } from "./html-to-text.js";
export { installedVersion } from "./installed-version.js";
export { mapWithConcurrency } from "./concurrency.js";
export { envInt } from "./env-int.js";
export { networkLaneConcurrency } from "./network-lane.js";
export {
  resolveSupabaseKey,
  initSupabaseFromConfig,
} from "./supabase-client.js";
export type { SupabaseClientOptions } from "./supabase-client.js";
export {
  extractFieldString,
  extractJsonObjectSlice,
  parseJsonWithRepair,
  repairTrailingCommas,
  repairUnescapedQuotes,
  stripCodeFences,
} from "./json-salvage.js";
export type { JsonRepairClass, RepairedJson } from "./json-salvage.js";
export {
  redactContactDetails,
  findContactDetails,
  STREET_ADDRESS,
} from "./redaction.js";
export type { RedactionHit, RedactionResult } from "./redaction.js";
export { locateQuote, normaliseForLocate } from "./quote-locator.js";
export type { LocatedQuote } from "./quote-locator.js";
export { supportRatio, MIN_SUPPORT } from "./claim-support.js";

export { escapeRegExp } from "./escape-regexp.js";
export { boundedReason, withStage, UNBOUNDED_REASON } from "./with-stage.js";
export { buildSkipKey, laneJobId, stableHash } from "./skip-key.js";
export {
  manifestDigestFromTags,
  normaliseDigest,
  ollamaTagKey,
  weightsDigestFromModelfile,
} from "./ollama-digest.js";
export type { OllamaTagsResponse } from "./ollama-digest.js";
export { createBulkDownloadScope } from "./bulk-download-scope.js";
export type {
  BulkDownloadScope,
  ScopedDownload,
} from "./bulk-download-scope.js";
export type { SkipKeyInputs } from "./skip-key.js";
export type {
  StageContext,
  StageItemOutcome,
  StageOutcome,
  WithStageDeps,
} from "./with-stage.js";
