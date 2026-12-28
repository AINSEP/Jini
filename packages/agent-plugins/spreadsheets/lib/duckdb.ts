import { fork } from 'node:child_process';
import type { DuckDbInput } from './duckdb-worker.js';
import type { SheetResult, TableQueryEngine } from './ports.js';
import { fail, type Result } from './types.js';

declare const SPREADSHEET_DUCKDB_WORKER: string;

function runWorker(input: DuckDbInput, signal: AbortSignal): Promise<Result<SheetResult>> {
  return new Promise(resolve => {
    const child = fork(SPREADSHEET_DUCKDB_WORKER, [], {
      signal, killSignal: 'SIGKILL', execArgv: [], env: {}, serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    let result: Result<SheetResult> | undefined;
    child.once('message', (reply: Result<SheetResult>) => { result = reply; });
    // Wait for reaping before allowing a new native query, even on abort.
    child.on('error', () => { child.kill('SIGKILL'); });
    child.once('close', code => {
      if (code === 0 && result) resolve(result);
      else resolve(fail({ code: 'duckdb_worker_failed', message: 'The DuckDB query worker stopped.' }));
    });
    child.send(input, error => {
      // A failed shipment can leave the worker listening for input forever.
      if (error) child.kill('SIGKILL');
    });
  });
}

/** An opt-in engine. Each query runs in its own memory-only process. */
export function createDuckDbAnalysis(): TableQueryEngine<string> {
  let busy = false;
  return {
    async query({ table, query, limit, offset = 0, signal }) {
      // Avoid overlapping native memory budgets within this connector instance.
      if (busy) return fail({ code: 'sql_busy', message: 'Another SQL query is still running.' });
      if (signal.aborted) return fail({ code: 'cancelled', message: 'The spreadsheet query was cancelled.' });
      // The public analysis port also serves callers outside the connector's schema validation.
      if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(offset) || offset < 0) {
        return fail({ code: 'bad_page', message: 'Use a positive page limit and a nonnegative offset.' });
      }
      busy = true;
      const deadline = AbortSignal.timeout(5_000);
      try {
        const result = await runWorker({ table, query, limit, offset }, AbortSignal.any([signal, deadline]));
        // Prefer the explicit cancellation or deadline over the worker exit code.
        if (signal.aborted) return fail({ code: 'cancelled', message: 'The spreadsheet query was cancelled.' });
        if (deadline.aborted) return fail({ code: 'sql_timeout', message: 'The SQL query exceeded its five-second analysis limit.' });
        return result;
      } finally {
        busy = false;
      }
    },
  };
}
