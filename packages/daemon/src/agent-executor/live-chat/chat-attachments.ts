import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { isProcessAlive } from '@jini-ai/platform/process';

const PREFIX = 'jini-chat-attachments-';
const OWNED = /^jini-chat-attachments-(\d+)-/;

/**
 * Removes parent folders left by processes that ended without closing. A live or reused pid keeps its
 * folder; one this user may not remove stays where it is.
 */
export async function sweepChatAttachments(
  _required: Record<string, never> = {},
  { directory = tmpdir(), isAlive = isProcessAlive }: { directory?: string; isAlive?: (pid: number) => boolean } = {},
): Promise<void> {
  for (const name of await readdir(directory)) {
    const owner = OWNED.exec(name);
    if (!owner || isAlive(Number(owner[1]))) continue;
    await rm(join(directory, name), { recursive: true, force: true }).catch(() => {});
  }
}

export interface ChatAttachmentTurn {
  readonly key: string;
  readonly prompt: string;
  readonly imagePaths: readonly string[] | undefined;
  readonly extraAllowedDirs: readonly string[] | undefined;
}

export interface StagedChatAttachments {
  readonly imagePaths: string[];
  readonly extraAllowedDirs: string[];
  /** This turn's copies, for the run to delete. */
  readonly copies: string[];
}

/**
 * A live process restarts when its allowed folders change, and each message's uploads arrive in a new
 * folder. Each chat gets one folder instead, granted on every turn, with that turn's images copied in.
 * Only the chat's own folder is granted, never the parent that holds the other chats'.
 */
export function createChatAttachments() {
  let root: Promise<string> | undefined;
  let closed = false;
  // A private, randomly named parent: another OS user cannot create it first in a shared temp folder.
  // The pid in the name is how a later process knows it may sweep the folder.
  const rootDir = () => {
    if (closed) throw new Error('Chat attachments are closed.');
    return root ??= mkdtemp(join(tmpdir(), `${PREFIX}${process.pid}-`)).then(path => realpath(path));
  };
  /** Removes every chat's folder. Nothing is staged afterwards. */
  async function close(): Promise<void> {
    closed = true;
    const created = await root?.catch(() => undefined);
    if (created) await rm(created, { recursive: true, force: true });
  }

  return Object.assign(async function stage({ key, prompt, imagePaths = [], extraAllowedDirs = [] }: ChatAttachmentTurn): Promise<StagedChatAttachments> {
    const images = imagePaths.filter(Boolean);
    const folder = join(await rootDir(), createHash('sha256').update(key).digest('hex').slice(0, 32));
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const copies = images.map(path => join(folder, `${randomUUID()}-${basename(path)}`));
    const results = await Promise.allSettled(images.map((path, index) => copyFile(path, copies[index]!)));
    const failed = results.find(result => result.status === 'rejected');
    if (failed) {
      await Promise.allSettled(copies.map(copy => rm(copy, { force: true })));
      throw failed.reason;
    }
    const uploadDirs = new Set(images.map(path => dirname(path)));
    // A folder the message itself names also holds other attached files, so it stays granted.
    const kept = extraAllowedDirs.filter(dir => !uploadDirs.has(dir) || prompt.includes(dir));
    return { imagePaths: copies, extraAllowedDirs: [...kept, folder], copies };
  }, { close });
}
