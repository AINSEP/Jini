import { Console } from 'node:console';
import { startTier2Worker, type StartTier2WorkerRequired } from './start.js';

export const TIER2_PROCESS_MAX_BYTES = 16 * 1024 * 1024;

async function readRequest(): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.from(chunk);
    bytes += buffer.byteLength;
    // A host using this entry directly still cannot make it buffer an unbounded request.
    if (bytes > TIER2_PROCESS_MAX_BYTES) throw new Error('Tier-2 sandbox request exceeds the message limit.');
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/**
 * One-call entry for a compiled host binding inside the Linux process sandbox.
 * The child uses stdin for the serialized request and stdout for its sole protocol reply.
 */
export async function serveTier2ProcessCall(
  required: Omit<StartTier2WorkerRequired, 'workerData' | 'parentPort'>,
): Promise<void> {
  const workerData = await readRequest();
  // Plugin console output goes to bounded diagnostic stderr instead of mixing with the reply.
  globalThis.console = new Console(process.stderr);
  await startTier2Worker({
    ...required,
    workerData,
    parentPort: { postMessage: reply => process.stdout.write(JSON.stringify(reply)) },
  });
}
