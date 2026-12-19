import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, it } from 'vitest';
import { resolveOnPath } from '../executables.js';

it('uses quoted absolute PATH directories and ignores home and relative candidates', async () => {
  const root = await mkdtemp(join(tmpdir(), 'path-only-'));
  try {
    const shellBin = join(root, 'shell path');
    const userBin = join(root, '.local', 'bin');
    const suffix = process.platform === 'win32' ? '.EXE' : '';
    const binary = join(shellBin, 'fixture-cli' + suffix);
    await mkdir(shellBin);
    await mkdir(userBin, { recursive: true });
    await writeFile(binary, '', { mode: 0o700 });
    await writeFile(join(userBin, 'home-cli' + suffix), '', { mode: 0o700 });
    const env = { HOME: root, PATH: ['.', 'relative', `"${shellBin}"`].join(delimiter) };
    expect(resolveOnPath({ bin: 'fixture-cli' }, { env, pathOnly: true })).toBe(binary);
    expect(resolveOnPath({ bin: 'home-cli' }, { env, pathOnly: true })).toBeNull();
    expect(resolveOnPath({ bin: '../.local/bin/home-cli' }, { env, pathOnly: true })).toBeNull();
  } finally { await rm(root, { recursive: true, force: true }); }
});
