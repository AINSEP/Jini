import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const extensions: ReadonlyMap<string, string> = new Map([
  ['image/png', '.png'], ['image/jpeg', '.jpg'], ['image/webp', '.webp'],
  ['image/gif', '.gif'], ['application/pdf', '.pdf'], ['text/plain', '.txt'],
  ['text/csv', '.csv'], ['application/json', '.json'],
]);

/** Stage binary attachments for a local CLI. Keep the handle alive until the CLI has finished. */
export async function stageCliAttachments({ attachments }: {
  attachments: readonly { bytes: Uint8Array; mime: string }[];
}, { directory = tmpdir() }: { directory?: string } = {}) {
  const stagingDirectory = await mkdtemp(join(directory, 'jini-attachments-'));
  const dispose = () => rm(stagingDirectory, { recursive: true, force: true });
  const files: { path: string; mime: string }[] = [];
  try {
    for (const { bytes, mime } of attachments) {
      // Use generated names and a fixed extension mapping so MIME cannot supply a path.
      const path = join(stagingDirectory, `attachment-${files.length + 1}${extensions.get(mime.toLowerCase()) ?? '.bin'}`);
      await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
      files.push({ path, mime });
    }
    return { files, dispose, [Symbol.asyncDispose]: dispose };
  } catch (error) {
    try {
      await dispose();
    } catch (cleanupError) {
      // Preserve both errors when a staging failure also leaves files requiring cleanup.
      throw new AggregateError([error, cleanupError], 'Attachment staging and cleanup failed.', { cause: error });
    }
    throw error;
  }
}
