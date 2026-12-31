import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

it('has checked-in plugin text that matches delete-plugin.ts and its imports', async () => {
  const script = fileURLToPath(new URL('../../../scripts/generate-delete-plugin.mjs', import.meta.url));
  await expect(promisify(execFile)(process.execPath, [script, '--check'])).resolves.toBeTruthy();
}, 60_000);
