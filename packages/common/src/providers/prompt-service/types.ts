/**
 * Prompt Service Types
 *
 * Types for the AI prompt template system.
 */

/**
 * Response from the prompt client (DB-backed or remote AI Prompt Service).
 */
export interface PromptServiceResponse {
  /** The composed prompt text */
  promptText: string;
  /** Hash of the prompt template version */
  promptHash: string;
  /** Version identifier of the prompt template, as the prompt service states it */
  promptVersion: string;
  /**
   * The A/B experiment that served this prompt, and its variant (#1649).
   * Null when no experiment ran or the local copy answered. prompt-service
   * assigns a variant per client, so every output this client composes from
   * the template belongs to the same variant.
   */
  experimentId?: string | null;
  variantName?: string | null;
  /**
   * True when a prompt service is configured but the local copy answered —
   * degraded: the copy may have drifted from what the service attests.
   */
  fallback?: boolean;
}
