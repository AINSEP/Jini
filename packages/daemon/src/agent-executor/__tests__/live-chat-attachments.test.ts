import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createChatAttachments, sweepChatAttachments } from '../live-chat/chat-attachments.js';

describe('live chat attachments', () => {
  it('grants the same per-chat folder on every turn, and a different one to another chat', async () => {
    const upload = await mkdtemp(join(tmpdir(), 'upload-'));
    const image = join(upload, 'shot.png');
    await writeFile(image, 'pixels');
    const stage = createChatAttachments();
    const first = await stage({ key: 'chat-a', prompt: 'look', imagePaths: [image], extraAllowedDirs: ['/docs', upload] });
    const next = await stage({ key: 'chat-a', prompt: 'and now?', imagePaths: [], extraAllowedDirs: ['/docs'] });
    const other = await stage({ key: 'chat-b', prompt: 'hi', imagePaths: [], extraAllowedDirs: [] });
    const folder = dirname(first.copies[0]!);
    expect(first.extraAllowedDirs).toEqual(['/docs', folder]);
    expect(next.extraAllowedDirs).toEqual(['/docs', folder]);
    expect(other.extraAllowedDirs).not.toContain(folder);
    expect(await readdir(other.extraAllowedDirs[0]!)).toEqual([]);
    expect(first.imagePaths).toEqual(first.copies);
    const named = await stage({ key: 'chat-a', prompt: `read ${upload}/notes.txt`, imagePaths: [image], extraAllowedDirs: [upload] });
    expect(named.extraAllowedDirs).toEqual([upload, folder]);
    await rm(upload, { recursive: true, force: true });
    await rm(dirname(folder), { recursive: true, force: true });
  });

  it('removes its parent folder on close and stages nothing afterwards', async () => {
    const stage = createChatAttachments();
    const staged = await stage({ key: 'chat-a', prompt: 'hi', imagePaths: [], extraAllowedDirs: [] });
    const root = dirname(staged.extraAllowedDirs[0]!);
    await stage.close();
    await expect(readdir(root)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stage({ key: 'chat-a', prompt: 'hi', imagePaths: [], extraAllowedDirs: [] })).rejects.toThrow('closed');
  });

  it('sweeps only the folders of ended processes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'sweep-'));
    for (const name of ['jini-chat-attachments-11-dead', 'jini-chat-attachments-22-live', 'unrelated']) {
      await mkdir(join(directory, name, 'chat'), { recursive: true });
    }
    await sweepChatAttachments({}, { directory, isAlive: pid => pid === 22 });
    expect((await readdir(directory)).sort()).toEqual(['jini-chat-attachments-22-live', 'unrelated']);
    await rm(directory, { recursive: true, force: true });
  });
});
