import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// The package inspection starts npm, so it needs a separate budget from in-process UI tests.
it('includes the UI binding runtime and types in the package alongside the headless root', { timeout: 30_000 }, async () => {
  const cwd = fileURLToPath(new URL('../../../', import.meta.url));
  // Give npm the local package explicitly so workspace discovery cannot select additional packages.
  const { stdout } = await promisify(execFile)('npm', ['pack', cwd, '--workspaces=false', '--dry-run', '--json', '--ignore-scripts'], {
    cwd, encoding: 'utf8', timeout: 25_000,
  });
  const [{ files }] = JSON.parse(stdout) as [{ files: { path: string }[] }];
  expect(files.map((file) => file.path)).toEqual(expect.arrayContaining([
    'dist/index.js',
    'dist/index.d.ts',
    'dist/react/ui-binding.js',
    'dist/react/ui-binding.d.ts',
  ]));
});
