import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// The package inspection starts npm, so it needs a separate budget from in-process UI tests.
it('includes the UI binding runtime and types in the package alongside the headless root', { timeout: 30_000 }, () => {
  const cwd = fileURLToPath(new URL('../../../', import.meta.url));
  const [{ files }] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd, encoding: 'utf8',
  })) as [{ files: { path: string }[] }];
  expect(files.map((file) => file.path)).toEqual(expect.arrayContaining([
    'dist/index.js',
    'dist/index.d.ts',
    'dist/react/ui-binding.js',
    'dist/react/ui-binding.d.ts',
  ]));
});
