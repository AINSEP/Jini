/** Isolated local fixtures for a development host. They do not use the host's live dependencies. */
import { execFile } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { DevelopmentFaultInput, DevelopmentFaultPort } from './observability-fault-tool.js';

const exec = promisify(execFile);
const SLOW_CALL_MS = 500;

function reportRejection(work: (signal: AbortSignal) => unknown) {
  return async ({ signal, report }: DevelopmentFaultInput): Promise<void> => {
    try {
      await work(signal);
    } catch (error) {
      // An aborted test did not exercise its intended failure.
      signal.throwIfAborted();
      await report(error);
    }
  };
}

async function interruptedStream(signal: AbortSignal): Promise<void> {
  const cut = new Error('The fixture model stream ended with a transport error.');
  const stream = new ReadableStream<Uint8Array>({
    start: controller => controller.enqueue(new Uint8Array([1])),
    pull: controller => controller.error(cut),
  });
  const reader = stream.getReader();
  try {
    await reader.read();
    signal.throwIfAborted();
    await reader.read();
  } finally {
    reader.releaseLock();
  }
}

function fullDatabase(): void {
  using db = new DatabaseSync(':memory:');
  // A memory-only database with a deliberately tiny page limit fails through the real SQLite driver.
  db.exec('PRAGMA max_page_count = 8; CREATE TABLE fixture (data BLOB NOT NULL)');
  db.prepare('INSERT INTO fixture(data) VALUES(?)').run(Buffer.alloc(128 * 1024));
}

function browserDelivery({ report }: DevelopmentFaultInput): Promise<void> {
  const page = new EventTarget();
  return new Promise<void>((resolve, reject) => {
    page.addEventListener('error', event => {
      const error = (event as CustomEvent<Error>).detail;
      Promise.resolve().then(() => report(error)).then(() => resolve(), reject);
    }, { once: true });
    page.dispatchEvent(new CustomEvent('error', { detail: new TypeError('The fixture page failed to render.') }));
  });
}

/** Put this port in a disposable development host or inject its own scenario adapters instead. */
export function createIsolatedFaultFixtures(): Required<DevelopmentFaultPort> {
  return {
    tool_throw: reportRejection(() => { throw new TypeError('The fixture tool rejected the operation.'); }),
    model_stream_cut: reportRejection(interruptedStream),
    // The executable is a file, so it cannot be the working directory of a new process.
    launch_failure: reportRejection(signal => exec(process.execPath, ['--version'], { cwd: process.execPath, env: {}, signal })),
    child_crash: reportRejection(signal => exec(process.execPath, ['-e', 'process.exit(17)'], { env: {}, signal })),
    database_full: reportRejection(fullDatabase),
    export_down: reportRejection(async () => {
      // A mock collector intentionally refuses delivery. It makes no outbound request.
      const rejected = new Response(null, { status: 503 });
      throw Object.assign(new Error('The fixture collector is unavailable.'), { status: rejected.status });
    }),
    browser_error: browserDelivery,
    slow_call: async ({ signal, report }) => {
      await setTimeout(SLOW_CALL_MS, undefined, { signal });
      await report(new Error('The fixture operation exceeded its expected duration.'));
    },
  };
}
