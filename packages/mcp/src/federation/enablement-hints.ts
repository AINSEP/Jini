import type { RemoteToolAnnotations } from "./ports.js";

/** Capability hints exclude the remote's free-text display title. */
export function capabilityToolHints(annotations: RemoteToolAnnotations | undefined): RemoteToolAnnotations {
  return {
    readOnlyHint: annotations?.readOnlyHint,
    destructiveHint: annotations?.destructiveHint,
    idempotentHint: annotations?.idempotentHint,
    openWorldHint: annotations?.openWorldHint,
  };
}
