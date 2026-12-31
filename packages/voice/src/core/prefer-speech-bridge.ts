/**
 * @file One transcription source with another behind it, for a host that has two: the first is used
 * while it says it is available, and the second when it does not.
 */
import { orFallback } from "@jini-ai/core/errors/idioms";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { createConsoleLogger } from "@jini-ai/core/primitives";
import type { SpeechBridge, TranscriptionAvailability } from "../contracts/speech-transcription.js";

const logger = createConsoleLogger({ prefix: "[voice]" });

function logProblem({ error, step }: { error: unknown; step: string }): void {
  logger.warn({ message: `Could not ${step}` }, { meta: { failureClass: describeErrorForLog({ err: error }) } });
}

/** A source that can not even answer counts as unavailable. */
function availabilityOf(bridge: SpeechBridge): Promise<TranscriptionAvailability> {
  return orFallback({ work: () => bridge.isAvailable(), fallback: { available: false }, step: "check the preferred transcription source" }, { observe: logProblem });
}

/** Availability is asked before each use, so a source that comes or goes is picked up. */
export function preferSpeechBridge({ preferred, fallback }: { preferred: SpeechBridge; fallback: SpeechBridge }): SpeechBridge {
  const choose = async () => (await availabilityOf(preferred)).available ? preferred : fallback;
  return {
    async isAvailable() {
      const first = await availabilityOf(preferred);
      return first.available ? first : fallback.isAvailable();
    },
    transcribe: async (args) => (await choose()).transcribe(args),
    ...(preferred.openStream || fallback.openStream
      ? { openStream: async (request) => (await choose()).openStream?.(request) } : {}),
  };
}
