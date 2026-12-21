import { createRequire } from 'node:module';
import { fork } from 'node:child_process';
import type { SheetResult } from './ports.js';
import type { WorkbookSqlEngine, WorkbookSqlQuery } from './sql.js';
import type { SqliteInput, SqliteReply } from './sqlite-worker.adapter.js';

// The standalone connector copies its bundled worker alongside the server.
declare const WORKBOOK_SQLITE_WORKER: string | undefined;

function codedError(code: string, message: string, cause?: unknown) {
  return Object.assign(new Error(message, { cause }), { code });
}

function resolvePeer(entry: URL | string) {
  try {
    return createRequire(entry).resolve('better-sqlite3');
  } catch (cause) {
    // Package resolution is kept separate from loading its native binding.
    if ((cause as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') throw cause;
    throw codedError('missing-better-sqlite3', 'Install better-sqlite3 to enable SQLite spreadsheet queries.', cause);
  }
}

function runWorker(entry: URL | string, input: SqliteInput, signal: AbortSignal): Promise<SheetResult> {
  return new Promise((resolve, reject) => {
    // A process can be stopped while SQLite is still inside a synchronous native call.
    const worker = fork(entry, [], { execArgv: [], serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const abort = () => {
      reject(codedError('cancelled', 'The spreadsheet query was cancelled.', signal.reason));
      worker.kill('SIGKILL');
    };
    signal.addEventListener('abort', abort, { once: true });
    worker.once('message', message => {
      const reply = message as SqliteReply;
      if (reply.ok) resolve(reply.result);
      else reject(codedError(reply.code, reply.message));
    });
    worker.once('error', cause => reject(codedError('sqlite-worker-failed', 'The spreadsheet SQLite worker failed.', cause)));
    worker.once('close', () => {
      signal.removeEventListener('abort', abort);
      // This only takes effect if the worker exits before replying.
      reject(codedError('sqlite-worker-failed', 'The spreadsheet SQLite worker exited without a result.'));
    });
    worker.send(input, error => {
      // A failed IPC shipment can leave the child waiting for its input.
      if (!error) return;
      reject(codedError('sqlite-worker-failed', 'Could not send the worksheet to the SQLite worker.', error));
      worker.kill('SIGKILL');
    });
  });
}

/** Optional adapter. Loading the module does not load the native peer. */
export function createWorkbookSqliteAnalysis(options: { responseBudget?: SqliteInput['responseBudget'] } = {}): WorkbookSqlEngine {
  return {
    async query({ signal, ...query }: WorkbookSqlQuery) {
      signal.throwIfAborted();
      // The package resolves its own worker; the standalone bundle supplies its copied path.
      const entry = typeof WORKBOOK_SQLITE_WORKER === 'string'
        ? WORKBOOK_SQLITE_WORKER : new URL('./sqlite-worker.adapter.js', import.meta.url);
      const peer = resolvePeer(entry);
      return runWorker(entry, { ...query, peer, responseBudget: options.responseBudget }, signal);
    },
  };
}
