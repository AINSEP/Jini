import { spawn } from 'node:child_process';
import { constants as osConstants, setPriority } from 'node:os';

export interface VideoProcessOptions {
  timeoutMs: number;
  maxOutputBytes: number;
  signal?: AbortSignal;
  /** Handles each stdout chunk synchronously. When supplied, stdout is not captured or capped and the result is empty. */
  onStdoutChunk?: (chunk: Uint8Array) => void;
}
export type VideoProcessRunner = (required: { command: string; args: readonly string[] }, optional: VideoProcessOptions) => Promise<Uint8Array>;
export class VideoProcessError extends Error {
  constructor(readonly reason: 'unavailable' | 'timeout' | 'canceled' | 'invalid', message: string) { super(message); }
}

/** Run the binary directly and lower its priority when the OS permits it. Wait for close so the
 * caller can hold the extraction lock until the process and its pipes are closed. */
export const runLowPriorityVideoProcess = async (
  { command, args, platform = process.platform, spawnProcess = spawn, setProcessPriority = setPriority, killGroup = ({ pid }: { pid: number }) => { process.kill(-pid, 'SIGKILL'); } }: {
    command: string; args: readonly string[]; platform?: NodeJS.Platform; spawnProcess?: typeof spawn;
    setProcessPriority?: (pid: number, priority: number) => void;
    killGroup?: (required: { pid: number }, optional: Record<string, never>) => void;
  },
  { timeoutMs, maxOutputBytes, signal, onStdoutChunk }: VideoProcessOptions,
): Promise<Uint8Array> => {
  if (signal?.aborted) throw new VideoProcessError('canceled', 'Video preview canceled.');
  if (timeoutMs <= 0) throw new VideoProcessError('timeout', 'Video preview timed out.');
  return new Promise((resolve, reject) => {
    const windows = platform === 'win32';
    const child = spawnProcess(command, [...args], { detached: !windows, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    if (child.pid !== undefined) {
      try { setProcessPriority(child.pid, osConstants.priority.PRIORITY_LOW); }
      catch { /* Priority can be unsupported or the process can have already exited. */ }
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    let stopped: VideoProcessError | undefined;
    let settled = false;
    const stop = (error: VideoProcessError) => {
      if (stopped || settled) return;
      stopped = error;
      // Windows has no negative-PID process groups. FFmpeg is the direct child, never a shell.
      if (windows || child.pid === undefined) child.kill('SIGKILL');
      else {
        try { killGroup({ pid: child.pid }, {}); }
        catch { child.kill('SIGKILL'); }
      }
    };
    const timer = setTimeout(() => stop(new VideoProcessError('timeout', 'Video preview timed out.')), timeoutMs);
    const abort = () => stop(new VideoProcessError('canceled', 'Video preview canceled.'));
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (error) reject(error); else resolve(Buffer.concat(chunks));
    };
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stopped || settled) return;
      if (onStdoutChunk) {
        try { onStdoutChunk(chunk); }
        catch { stop(new VideoProcessError('invalid', 'Video output could not be delivered.')); }
        return;
      }
      bytes += chunk.length;
      if (bytes > maxOutputBytes) { stop(new VideoProcessError('invalid', 'Video preview exceeded its output limit.')); return; }
      chunks.push(chunk);
    });
    // Drain diagnostics but do not retain unbounded stderr or expose host paths to the model.
    child.stderr?.resume();
    child.once('error', (error: NodeJS.ErrnoException) => finish(new VideoProcessError(error.code === 'ENOENT' || error.code === 'EACCES' ? 'unavailable' : 'invalid', 'Video process could not start.')));
    child.once('close', (code: number | null) => finish(stopped ?? (code === 0 ? undefined : new VideoProcessError('invalid', 'Video preview could not decode this clip.'))));
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
  });
};

export interface VideoExtractionLock {
  /** Synchronous acquisition prevents races before the first awaited probe. */
  tryAcquire(required: Record<string, never>, optional: Record<string, never>): (() => void) | undefined;
}
/** A host may share this lock across its adapters to enforce a decoder budget.
 * Returns a synchronous try-acquire port; release follows decoder cleanup. @complexity O(1). */
export function createVideoExtractionLock(_required: Record<string, never>, _optional: Record<string, never> = {}): VideoExtractionLock {
  let extracting = false;
  return {
    tryAcquire() {
      if (extracting) return undefined;
      extracting = true;
      let released = false;
      return () => { if (!released) { released = true; extracting = false; } };
    }
  };
}
// Shared across ALL adapter instances: a second catalog/tenant cannot run a second ffmpeg in this
// process. Fail busy instead of holding arbitrary numbers of uploaded videos in a pending queue.
export const defaultExtractionLock = createVideoExtractionLock({});
