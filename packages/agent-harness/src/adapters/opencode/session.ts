import { execFile } from 'node:child_process';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Message, OpencodeClient, Part, Session } from '@opencode-ai/sdk/v2';

/** The shape `opencode export` writes and `opencode import` reads. */
export interface OpenCodeSnapshot {
  info: Session;
  messages: { info: Message; parts: Part[] }[];
}

/** Where to run the import: the same executable and data directory as the server. */
export interface OpenCodeImport {
  binary: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
  home: string;
}

export async function importSession(target: OpenCodeImport, snapshot: OpenCodeSnapshot, signal: AbortSignal) {
  const file = join(target.home, `resume-${snapshot.info.id}.json`);
  // Rules saved with a chat would come after the person's configuration, which may also have changed since.
  // JSON leaves out an undefined value.
  const info = { ...snapshot.info, permission: undefined };
  await writeFile(file, JSON.stringify({ ...snapshot, info }), { mode: 0o600 });
  try {
    await promisify(execFile)(target.binary, ['import', file], { cwd: target.cwd, env: target.env, signal });
  } finally {
    await rm(file, { force: true });
  }
  return snapshot.info.id;
}

export async function exportSession(client: OpencodeClient, sessionID: string): Promise<OpenCodeSnapshot> {
  const options = { signal: AbortSignal.timeout(10_000), throwOnError: true as const };
  const [{ data: info }, { data: messages }] = await Promise.all([
    client.session.get({ sessionID }, options),
    client.session.messages({ sessionID }, options),
  ]);
  return { info, messages };
}
