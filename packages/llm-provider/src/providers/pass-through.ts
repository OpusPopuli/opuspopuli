import type { GenerateOptions, ILLMProvider } from "@opuspopuli/common";

/**
 * The members a provider wrapper hands straight to the provider it wraps —
 * shared by `withLaneQueue` and `withLaneMetrics`, so a member added to
 * `ILLMProvider` is delegated by both or neither.
 *
 * Listed explicitly rather than spread from the provider: a class instance's
 * methods live on its prototype, which a spread does not copy.
 */
export function passThrough(
  provider: ILLMProvider,
): Pick<
  Required<ILLMProvider>,
  | "generateStream"
  | "getName"
  | "getModelName"
  | "getModelDigest"
  | "getManifestDigest"
  | "isAvailable"
> {
  return {
    generateStream: (prompt: string, options?: GenerateOptions) =>
      provider.generateStream(prompt, options),
    getName: () => provider.getName(),
    getModelName: () => provider.getModelName(),
    getModelDigest: () => provider.getModelDigest(),
    getManifestDigest: async () => provider.getManifestDigest?.(),
    isAvailable: () => provider.isAvailable(),
  };
}
