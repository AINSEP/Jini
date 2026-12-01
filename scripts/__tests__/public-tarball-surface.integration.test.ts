/** Consume fresh cloud builds through real archives, without workspace links or package builds. */
import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildPackageSurface, type PackageSurface } from '../lib/api-surface.js';
import { duplicateManifestExportKeys } from '../lib/package-sources.js';
import { assertPackedExports } from '../lib/packed-exports.js';
import { copyRuntimeTree, fixture, pack, packages, run } from '../testing/packed-fixture.js';

const names = ['core', 'ui', 'chat', 'agent-runtime', 'protocol'];
let dir: string;
type Manifest = { name: string; exports: Record<string, unknown> };

function packedPackage(required: { name: string }): { pkgDir: string; manifest: Manifest; source: string } {
  const pkgDir = join(dir, 'node_modules', '@jini-ai', required.name);
  const source = readFileSync(join(pkgDir, 'package.json'), 'utf8');
  return { pkgDir, manifest: JSON.parse(source) as Manifest, source };
}

function entrySurface(required: { name: string; entry: string }) {
  const { pkgDir, manifest } = packedPackage(required);
  // A removed export must fail, rather than being passed to the extractor as an undefined entry.
  expect(Object.keys(manifest.exports)).toContain(required.entry);
  return buildPackageSurface({ pkgDir, exportsField: { [required.entry]: manifest.exports[required.entry] } })[required.entry]!;
}

beforeAll(() => {
  dir = fixture('jini-public-tarball-surface-');
  // Copy declared runtime dependencies, then replace every package under examination with tarball files.
  // This lets the finalizer really import in plain Node without resolving checkout symlinks.
  copyRuntimeTree(dir, '@jini-ai/core', join(packages, 'core'));
  for (const name of names) pack(dir, name);
}, 120_000);

afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

describe('published tarball export contracts', () => {
  it.each(names)('%s ships every declared export target without duplicate keys', name => {
    const { pkgDir, manifest, source } = packedPackage({ name });
    expect(duplicateManifestExportKeys({ file: `${manifest.name}/package.json`, source })).toEqual([]);
    const packedPaths = readdirSync(pkgDir, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile()).map(entry => relative(pkgDir, join(entry.parentPath, entry.name)).split(sep).join('/'));
    expect(() => assertPackedExports({ manifest, packedPaths })).not.toThrow();
  });

  it('exports Icon and IconName without exposing ICON_RENDERERS from the packed UI root', () => {
    const symbols = entrySurface({ name: 'ui', entry: '.' }).symbols;
    expect(Object.keys(symbols)).toContain('Icon');
    expect(Object.keys(symbols)).toContain('IconName');
    expect(Object.keys(symbols)).not.toContain('ICON_RENDERERS');
  }, 30_000);

  it('preserves the published run-finalizer subpath, declarations and callable factory', () => {
    const entry = './server/run-finalizer';
    const baseline = JSON.parse(readFileSync(new URL('../../api-baseline/jini-ai__chat.json', import.meta.url), 'utf8')) as PackageSurface;
    expect(Object.keys(entrySurface({ name: 'chat', entry }).symbols)).toEqual(Object.keys(baseline[entry]!.symbols));
    const result = run(dir, `
      const { createAssistantRunFinalizer } = await import('@jini-ai/chat/server/run-finalizer');
      process.stdout.write(typeof createAssistantRunFinalizer);
    `);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('function');
  }, 30_000);

  it('preserves already-public provider helpers while their compatibility policy is unresolved', () => {
    const symbols = entrySurface({ name: 'agent-runtime', entry: '.' }).symbols;
    for (const name of ['parseSseJsonRecord', 'processOpenAiStreamFrame', 'runOpenAiToolTurn', 'testProviderConnection']) {
      expect(Object.keys(symbols)).toContain(name);
    }
  }, 30_000);

  it('keeps A2UI schemas private at their current protocol entry', () => {
    const symbols = Object.keys(entrySurface({ name: 'protocol', entry: './a2ui' }).symbols);
    expect(symbols).toContain('parseDynamicValue');
    expect(symbols).toContain('parseAgentToRendererMessage');
    expect(symbols.filter(name => name.endsWith('Schema'))).toEqual([]);
  }, 30_000);
});
