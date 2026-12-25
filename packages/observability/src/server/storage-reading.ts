/** @file Asks the app for its storage sizes every 10 minutes, without holding up the tick. */
import type { StorageProbe, StorageSize } from '@jini-ai/core/contracts/observability-module';
import { exportSafeName } from '@jini-ai/core/redaction';

const EVERY_TICKS = 10;

/**
 * Called once a tick, it returns a reading that has arrived since the last call, or `undefined`. The
 * first is asked for at the first tick. A probe still busy is not asked again.
 */
export function createStorageReading(
  { probe, report }: { probe: StorageProbe | undefined; report: (cause: unknown) => void },
): () => readonly StorageSize[] | undefined {
  let ticks = 0;
  let busy = false;
  let arrived: readonly StorageSize[] | undefined;

  async function read(from: StorageProbe): Promise<void> {
    busy = true;
    try {
      const sizes = await from.read();
      arrived = sizes.filter(size => exportSafeName(size.name) !== undefined);
      if (arrived.length < sizes.length) report(new Error('A storage name is not a label from code, so it is not watched'));
    } catch (cause) {
      report(cause);
    } finally {
      busy = false;
    }
  }

  return () => {
    const reading = arrived;
    arrived = undefined;
    if (probe !== undefined && !busy && ticks % EVERY_TICKS === 0) void read(probe);
    ticks++;
    return reading;
  };
}
