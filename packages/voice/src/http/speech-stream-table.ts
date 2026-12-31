/** @file The live streams one HTTP handler holds, with their timers and open responses. */
import type { TranscriptionStream } from "../contracts/speech-stream.js";
import type { StreamBudget } from "../core/speech-stream-limits.js";

export interface HttpStreamEntry extends StreamBudget {
  finishing: boolean;
  stream?: TranscriptionStream | undefined;
  idle?: ReturnType<typeof setTimeout> | undefined;
  deadline?: ReturnType<typeof setTimeout> | undefined;
  /** Ends the response that carries this stream's partials. */
  end(): void;
}

export function createHttpStreamTable({ maxStreams, maxDurationMs, idleTimeoutMs }: { maxStreams: number; maxDurationMs: number; idleTimeoutMs: number }) {
  const entries = new Map<string, HttpStreamEntry>();

  function drop(id: string): void {
    const entry = entries.get(id);
    if (!entry) return;
    entries.delete(id);
    clearTimeout(entry.idle);
    clearTimeout(entry.deadline);
    entry.stream?.cancel();
    entry.end();
  }
  function arm(id: string): void {
    const entry = entries.get(id);
    if (!entry) return;
    clearTimeout(entry.idle);
    entry.idle = setTimeout(() => drop(id), idleTimeoutMs);
  }
  return {
    get: (id: string): HttpStreamEntry | undefined => entries.get(id),
    drop,
    arm,
    /** False when there is no room. The duration limit starts here, so a slow open counts too. */
    add(id: string, entry: HttpStreamEntry): boolean {
      if (entries.size >= maxStreams) return false;
      entries.set(id, entry);
      entry.deadline = setTimeout(() => drop(id), maxDurationMs);
      return true;
    },
    /** Waiting for the final text is not idleness; the duration limit still applies. */
    finishing(entry: HttpStreamEntry): void {
      entry.finishing = true;
      clearTimeout(entry.idle);
    },
    dispose(): void {
      for (const id of [...entries.keys()]) drop(id);
    },
  };
}

export type HttpStreamTable = ReturnType<typeof createHttpStreamTable>;
