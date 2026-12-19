import { createHash } from 'node:crypto';
import { link, lstat, mkdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface Ticket { runId: string; port: number; token: string }

export function ticketName(runId: string): string {
  return createHash('sha256').update(runId).digest('hex') + '.json';
}

export async function privateDirectory(env: NodeJS.ProcessEnv): Promise<string> {
  const uid = process.getuid?.();
  const dir = env.JINI_DRIVER_DIR || join(tmpdir(), 'jini-driver-' + uid);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o077) !== 0) {
    throw new Error('JINI_DRIVER_DIR must be an owner-only directory');
  }
  return dir;
}

/** Publish a complete ticket atomically. Never place a token in argv, stdout or the run log. */
export async function publishTicket(env: NodeJS.ProcessEnv, ticket: Ticket) {
  const path = join(await privateDirectory(env), ticketName(ticket.runId));
  const temporary = path + '.tmp';
  await writeFile(temporary, JSON.stringify(ticket), { mode: 0o600, flag: 'wx' });
  try { await link(temporary, path); }
  finally { await unlink(temporary); }
  return () => unlink(path);
}
