import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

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
  // A private, randomly named parent: another OS user cannot create it first in a shared temp folder.
  const rootDir = () => root ??= mkdtemp(join(tmpdir(), 'jini-chat-attachments-')).then(path => realpath(path));

  return async function stage({ key, prompt, imagePaths = [], extraAllowedDirs = [] }: ChatAttachmentTurn): Promise<StagedChatAttachments> {
    const images = imagePaths.filter(Boolean);
    const folder = join(await rootDir(), createHash('sha256').update(key).digest('hex').slice(0, 32));
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const copies = await Promise.all(images.map(async path => {
      const copy = join(folder, `${randomUUID()}-${basename(path)}`);
      await copyFile(path, copy);
      return copy;
    }));
    const uploadDirs = new Set(images.map(path => dirname(path)));
    // A folder the message itself names also holds other attached files, so it stays granted.
    const kept = extraAllowedDirs.filter(dir => !uploadDirs.has(dir) || prompt.includes(dir));
    return { imagePaths: copies, extraAllowedDirs: [...kept, folder], copies };
  };
}
