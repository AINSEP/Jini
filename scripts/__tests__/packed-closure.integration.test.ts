import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { packAndRewrite } from '../lib/pack-jini-packages.js';

const scratch: string[] = [];
afterEach(() => { for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function packageFixture({ files }: { files: Record<string, string> }) {
  const root = mkdtempSync(join(tmpdir(), 'jini-packed-closure-'));
  scratch.push(root);
  const dir = join(root, 'source'), destDir = join(root, 'tarballs');
  mkdirSync(dir); mkdirSync(destDir);
  const name = '@jini-ai/closure-fixture';
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: '0.0.0', type: 'module',
    files: ['dist'], exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } },
    dependencies: { '@jini-ai/dependency': '0.0.0' } }));
  for (const [path, source] of Object.entries(files)) {
    const target = join(dir, path);
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, source);
  }
  const tarballPathByName = new Map([
    [name, join(destDir, 'jini-ai-closure-fixture-0.0.0.tgz')],
    ['@jini-ai/dependency', join(destDir, 'jini-ai-dependency-0.0.0.tgz')],
  ]);
  return { name, dir, destDir, tarballPathByName };
}

describe('real packed closure validation', () => {
  it('rejects a tarball missing a transitive import even when that file exists outside files', () => {
    const input = packageFixture({ files: {
      'dist/index.js': 'export * from "../internal/hidden.js";',
      'dist/index.d.ts': 'export declare const value: string;',
      'internal/hidden.js': 'export const value = "hidden";',
    } });
    expect(() => packAndRewrite(input)).toThrow(
      '@jini-ai/closure-fixture: dist/index.js imports missing packed file ../internal/hidden.js');
  }, 60_000);

  it('keeps the complete runtime/declaration closure and sibling tarball dependency rewrite', () => {
    const input = packageFixture({ files: {
      'dist/index.js': 'export * from "./value.js";',
      'dist/index.d.ts': 'export * from "./value.js";',
      'dist/value.js': 'export const value = "packed";',
      'dist/value.d.ts': 'export declare const value: string;',
    } });
    const tarball = packAndRewrite(input);
    const manifest = JSON.parse(execFileSync('tar', ['-xOf', tarball, 'package/package.json'], { encoding: 'utf8' }));
    expect(manifest.dependencies).toEqual({ '@jini-ai/dependency': `file:${input.tarballPathByName.get('@jini-ai/dependency')}` });
    expect(execFileSync('tar', ['-xOf', tarball, 'package/dist/value.js'], { encoding: 'utf8' }))
      .toBe('export const value = "packed";');
    expect(execFileSync('tar', ['-xOf', tarball, 'package/dist/value.d.ts'], { encoding: 'utf8' }))
      .toBe('export declare const value: string;');
  }, 60_000);
});
