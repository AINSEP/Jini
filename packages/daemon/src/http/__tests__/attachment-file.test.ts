import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { readResolvedAttachmentBytes } from '../attachment-file.js';

test('reads only one byte past the federation limit and preserves shorter attachments', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'attachment-read-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'notes.txt');
  const signal = new AbortController().signal;
  await writeFile(path, 'abcdef');
  const bytes = await readResolvedAttachmentBytes({ path, signal, maxBytes: 3 });
  expect(Buffer.from(bytes).toString()).toBe('abcd');
  await writeFile(path, 'xyz');
  const whole = await readResolvedAttachmentBytes({ path, signal, maxBytes: 3 });
  expect(Buffer.from(whole).toString()).toBe('xyz');
});
