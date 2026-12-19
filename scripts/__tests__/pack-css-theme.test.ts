import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { buildAndPackClosure } from '../lib/pack-jini-packages.js';

it('packs a CSS-only workspace package without running a build script', () => {
  const root = mkdtempSync(join(tmpdir(), 'jini-pack-css-'));
  try {
    const dir = join(root, 'packages', 'theme-fixture');
    const destDir = join(root, 'out');
    mkdirSync(dir, { recursive: true });
    mkdirSync(destDir);
    const name = '@jini-ai/theme-fixture';
    writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', files: ['theme.css'] }));
    writeFileSync(join(dir, 'theme.css'), ':root { --bg: white; }\n');
    const result = buildAndPackClosure({ repoRoot: root, rootNames: [name], destDir });
    expect(result.closure).toEqual([name]);
    const css = execFileSync('tar', ['-xOf', result.tarballPathByName.get(name)!, 'package/theme.css'], { encoding: 'utf8' });
    expect(css).toBe(':root { --bg: white; }\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
