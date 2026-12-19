import { fork, type ChildProcess, type ForkOptions } from 'node:child_process';
import { FileProcessingError, type FileAttachment } from '../base/contracts.js';
import type { IsolatedFileResult, Reply } from './extract.js';
import { IsolatedFileReaderError } from './queue.js';

export type Spawn = (worker: URL, options: ForkOptions) => Pick<ChildProcess, 'once' | 'send' | 'kill' | 'stderr'>;

function launch(spawn: Spawn, maxOldSpaceMb: number) {
  try {
    return spawn(new URL('./worker.js', import.meta.url), {
      execArgv: [`--max-old-space-size=${maxOldSpaceMb}`],
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
  } catch {
    // Spawn exceptions can disclose host paths.
    throw new IsolatedFileReaderError('CRASHED');
  }
}

function watchMemory(child: ReturnType<Spawn>) {
  let tail = '';
  let exhausted = false;
  // Drain stderr but retain only enough for diagnostics split across chunks. Never relay parser output.
  child.stderr?.on('data', chunk => {
    const text = tail + String(chunk);
    exhausted ||= /heap out of memory|allocation failed.*out of memory/i.test(text);
    tail = text.slice(-128);
  });
  return () => exhausted;
}

const refusalCodes: ReadonlySet<unknown> = new Set(['outside_root', 'unknown_attachment', 'too_large', 'unsupported_type', 'denied']);
const contentKinds: ReadonlySet<unknown> = new Set(['text', 'pages', 'csv', 'workbook', 'image']);

function validReply(value: unknown): value is Reply {
  // A stale or misconfigured host worker can send a different protocol.
  if (typeof value !== 'object' || value === null) return false;
  const reply = value as Record<string, unknown>;
  // Refusals carry a public reader code instead of extracted content.
  if (reply.ok === false) return typeof reply.message === 'string' && refusalCodes.has(reply.code);
  return reply.ok === true && typeof reply.text === 'string' && typeof reply.truncated === 'boolean'
    && contentKinds.has(reply.kind);
}

export async function runWorker(file: FileAttachment, signal: AbortSignal, maxOldSpaceMb: number, spawn: Spawn = fork) {
  const child = launch(spawn, maxOldSpaceMb);
  const exhausted = watchMemory(child);
  const kill = () => child.kill('SIGKILL');
  return new Promise<IsolatedFileResult>((resolve, reject) => {
    const fail = () => {
      reject(new IsolatedFileReaderError('CRASHED'));
      kill();
    };
    child.once('error', fail);
    // Close follows stderr drainage, so V8 diagnostics can distinguish OOM from other crashes.
    child.once('close', () => reject(new IsolatedFileReaderError(exhausted() ? 'OOM' : 'CRASHED')));
    child.once('message', (reply: unknown) => {
      // Never let a malformed IPC payload throw inside the host event loop.
      if (!validReply(reply)) {
        fail();
        return;
      }
      // Preserve the existing reader's safe format and size refusals.
      if (!reply.ok) {
        reject(new FileProcessingError(reply));
        return;
      }
      const { text, truncated, kind } = reply;
      resolve({ text, truncated, kind });
    });
    // Injected launchers can synchronously cancel before we have a child to kill.
    if (signal.aborted) {
      kill();
      reject(signal.reason);
      return;
    }
    signal.addEventListener('abort', kill, { once: true });
    try {
      child.send(file, error => {
        // Backpressure is normal. Only a callback error means the send failed.
        if (error) fail();
      });
    } catch {
      // Serialization can fail synchronously before the send callback is registered.
      fail();
    }
  }).finally(() => signal.removeEventListener('abort', kill));
}
