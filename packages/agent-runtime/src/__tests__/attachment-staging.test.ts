import { readFile, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { expect, it } from 'vitest';
import { stageCliAttachments } from '../attachment-staging.js';

it('stages exact bytes under generated names and disposes all files', async () => {
  const bytes = Uint8Array.of(0, 128, 255);
  const staged = await stageCliAttachments({
    attachments: [{ bytes, mime: 'image/png' }, { bytes, mime: '../../untrusted' }],
  });
  try {
    expect(staged.files.map(file => file.mime)).toEqual(['image/png', '../../untrusted']);
    expect(staged.files[0]!.path).toMatch(/attachment-1\.png$/);
    expect(staged.files[1]!.path).toMatch(/attachment-2\.bin$/);
    expect(await readFile(staged.files[0]!.path)).toEqual(Buffer.from(bytes));
    // Windows uses host ACLs. POSIX exposes the requested privacy through mode bits.
    if (process.platform !== 'win32') {
      expect((await stat(dirname(staged.files[0]!.path))).mode & 0o777).toBe(0o700);
      expect((await stat(staged.files[0]!.path)).mode & 0o777).toBe(0o600);
    }
  } finally {
    await staged[Symbol.asyncDispose]();
  }
  await expect(stat(staged.files[0]!.path)).rejects.toMatchObject({ code: 'ENOENT' });
  await staged.dispose();
});
