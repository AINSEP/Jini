/**
 * Chromium writes localStorage and IndexedDB to disk lazily, so a write made just before quit can be
 * lost. This collects the sessions a host opened and asks each to write out, once, at quit.
 */
import { createConsoleLogger } from '@jini-ai/core/primitives';

const logger = createConsoleLogger({ prefix: 'desktop' });

/** The slice of an Electron `Session` this touches. */
interface FlushableSession {
  flushStorageData?(): void;
}

interface StorageFlush {
  /** Remember a session. Adding the same one twice flushes it once. */
  add(required: { session: FlushableSession }): void;
  /** Flush every remembered session. Runs once and never throws, so it cannot block or fail a quit. */
  flush(): void;
}

function logFailure({ error }: { error: unknown }): void {
  logger.warn({ message: 'Could not save browser storage before quit.' }, { error });
}

/** @complexity O(1) to add; flush is O(n) sessions. */
function createStorageFlush(
  _required: Record<string, never> = {},
  { reportError = logFailure }: { reportError?: (required: { error: unknown }) => void } = {},
): StorageFlush {
  const sessions = new Set<FlushableSession>();
  let flushed = false;
  return {
    add({ session }) {
      sessions.add(session);
    },
    flush() {
      if (flushed) return;
      flushed = true;
      for (const session of sessions) {
        try {
          session.flushStorageData?.();
        } catch (error) {
          try {
            reportError({ error });
          } catch {
            // Reporting must not prevent the remaining sessions from flushing.
          }
        }
      }
    },
  };
}

export { createStorageFlush };
export type { FlushableSession, StorageFlush };
