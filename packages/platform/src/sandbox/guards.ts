import { collectProcessTreePids } from '@jini-ai/core/contracts/runtime/process';
import { spawn } from 'node:child_process';
import { lstat, readdir } from 'node:fs/promises';
import { totalmem } from 'node:os';
import { join } from 'node:path';

/**
 * Watches one running process's memory until `signal` aborts, calling `report` with its size in bytes about every
 * `tickMs`. A watch that cannot measure stays silent; the job's timeout still bounds it.
 */
export type MemoryWatch = (pid: number, report: (bytes: number) => void, signal: AbortSignal) => void;

/** Budgets for one sandboxed job, and how often they are checked. */
export type GuardLimits = { memoryBytes: number; diskBytes: number; tickMs: number; diskEntries: number };

const gib = 1024 ** 3;

/** One job may use a quarter of this computer's memory, but never less than 1.5 GB or more than 4 GB. */
export function memoryBudget(total = totalmem()) {
  return Math.min(4 * gib, Math.max(1.5 * gib, Math.floor(total / 4)));
}

/** The default budgets: memory from `memoryBudget`, 2 GB of files in the job's folders, checked every 250 ms. */
export function guardLimits(): GuardLimits {
  return { memoryBytes: memoryBudget(), diskBytes: 2 * gib, tickMs: 250, diskEntries: 20_000 };
}

/**
 * The memory watch for this platform. On macOS both the program leader's physical footprint (Activity Monitor's figure,
 * which counts compressed memory) and the whole process tree's resident size are watched; elsewhere the tree's
 * resident size is. A breach of either stops the job. Neither needs a native addon.
 */
export function platformMemoryWatch(options: { platform?: NodeJS.Platform; tickMs?: number } = {}): MemoryWatch {
  const tickMs = options.tickMs ?? 250;
  const tree = residentWatch(tickMs);
  if ((options.platform ?? process.platform) !== 'darwin') return tree;
  const footprint = footprintWatch(tickMs, () => undefined);
  return (pid, report, signal) => {
    footprint(pid, report, signal);
    tree(pid, report, signal);
  };
}

/** Physical footprint streamed by one `footprint --sample` helper, falling back to `fallback` if it stops early. */
function footprintWatch(tickMs: number, fallback: MemoryWatch, executable = '/usr/bin/footprint'): MemoryWatch {
  return (pid, report, signal) => {
    if (signal.aborted) return;
    const args = ['--sample', String(tickMs / 1000), '-f', 'bytes', '--noCategories', '-p', String(pid)];
    const helper = spawn(executable, args, { stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: '', LANG: 'C', LC_ALL: 'C' } });
    let measured = false;
    let buffer = '';
    const stop = () => helper.kill('SIGKILL');
    signal.addEventListener('abort', stop, { once: true });
    helper.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      buffer = (buffer + chunk).slice(-4096);
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const bytes = footprintBytes(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (bytes !== undefined) { measured = true; report(bytes); }
      }
    });
    const ended = () => {
      signal.removeEventListener('abort', stop);
      if (!measured && !signal.aborted) fallback(pid, report, signal);
    };
    helper.once('error', ended);
    helper.once('exit', ended);
  };
}

/** The footprint in one line of `footprint -f bytes` output, such as `name [123]: 64-bit    Footprint: 62611456 B`. */
export function footprintBytes(line: string) {
  if (/^\s*Summary/.test(line)) return undefined;
  const match = /\bFootprint:\s*(\d+)\s*B\b/.exec(line);
  return match ? Number(match[1]) : undefined;
}

/** Resident size of the process tree from `/bin/ps`, polled every `tickMs`. */
function residentWatch(tickMs: number, executable = '/bin/ps'): MemoryWatch {
  return (pid, report, signal) => {
    // A watcher should not outlive a launch that already stopped.
    if (signal.aborted) return;
    let busy = false;
    let current: ReturnType<typeof spawn> | undefined;
    const timer = setInterval(() => {
      // A slow sample must not accumulate additional ps children.
      if (busy) return;
      busy = true;
      const ps = spawn(executable, ['-axo', 'pid=,ppid=,rss='], { stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: '', LANG: 'C', LC_ALL: 'C' } });
      current = ps;
      let text = '';
      ps.stdout.setEncoding('utf8').on('data', (chunk: string) => { text = (text + chunk).slice(-1_000_000); });
      const done = () => {
        busy = false;
        current = undefined;
        const bytes = processTreeBytes(text, pid);
        if (bytes !== undefined && !signal.aborted) report(bytes);
      };
      // A failed spawn emits close after error. Complete the sample only once.
      ps.once('error', () => undefined);
      ps.once('close', done);
    }, tickMs);
    signal.addEventListener('abort', () => {
      clearInterval(timer);
      current?.kill('SIGKILL');
    }, { once: true });
  };
}

/** `ps -o pid=,ppid=,rss=` lines as process rows; malformed lines are ignored. */
function processRows(text: string) {
  return text.split('\n').flatMap(line => {
    const values = line.trim().split(/\s+/);
    if (values.length < 3) return [];
    const [pid, ppid, rss] = [Number(values[0]), Number(values[1]), Number(values[2])];
    if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(ppid) || !Number.isSafeInteger(rss) || rss < 0) return [];
    return [{ pid, ppid, rss, command: '' }];
  });
}

/** The RSS in bytes of `root` and every descendant it owns, or undefined when `root` is not listed. */
export function processTreeBytes(text: string, root: number) {
  const rows = processRows(text);
  if (!rows.some(row => row.pid === root)) return undefined;
  const owned = new Set(collectProcessTreePids({ processes: rows, rootPids: [root] }));
  return rows.filter(row => owned.has(row.pid)).reduce((sum, row) => sum + row.rss * 1024, 0);
}

/**
 * Bytes of files under `folders`, counted without following links. The walk stops early and returns `Infinity` once
 * it has seen more than `maxEntries` entries, so a job that makes huge numbers of tiny files is stopped too.
 */
export async function folderBytes(folders: readonly string[], maxEntries: number) {
  const tally = { bytes: 0, entries: 0, pending: [...folders] };
  for (let folder = tally.pending.pop(); folder !== undefined; folder = tally.pending.pop()) {
    if (!await countFolder(folder, tally, maxEntries)) return Number.POSITIVE_INFINITY;
  }
  return tally.bytes;
}

/** Add one folder's files to `tally` and queue its subfolders; false once the walk is past `maxEntries`. */
async function countFolder(folder: string, tally: { bytes: number; entries: number; pending: string[] }, maxEntries: number) {
  const names = await readdir(folder).catch(() => [] as string[]);
  for (const name of names) {
    // Bound work even if the job creates mostly empty files.
    tally.entries += 1;
    if (tally.entries > maxEntries) return false;
    const path = join(folder, name);
    const stat = await lstat(path).catch(() => undefined);
    if (!stat) continue;
    if (stat.isDirectory()) tally.pending.push(path);
    else tally.bytes += stat.size;
  }
  return true;
}
