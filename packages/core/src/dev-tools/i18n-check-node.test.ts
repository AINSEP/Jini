import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createNodeTranslationCheckPorts } from './i18n-check-node.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'jini-i18n-check-'));
  roots.push(root);
  const ports = createNodeTranslationCheckPorts({ write: () => {} });
  return { root, ports };
}

describe('Node translation check ports', () => {
  it('globs nested TS catalogs and excludes dependencies and generated or test files', async () => {
    const { root, ports } = workspace();
    for (const directory of ['src/deep', 'node_modules/dependency', '.git', 'dist', 'build', 'coverage', 'src/__tests__']) {
      mkdirSync(join(root, directory), { recursive: true });
      writeFileSync(join(root, directory, 'copy-i18n.ts'), 'export const COPY = {};');
    }
    writeFileSync(join(root, 'src/other.ts'), 'export const other = {};');
    expect(await ports.findFiles({ root, patterns: ['**/*-i18n.ts'] })).toEqual(['src/deep/copy-i18n.ts']);
  });

  it('loads a native module and reads a JSON policy relative to the host root', async () => {
    const { root, ports } = workspace();
    writeFileSync(join(root, 'copy.mjs'), 'export const COPY = { es: { Save: "Guardar" } };');
    writeFileSync(join(root, 'allowlist.json'), '{"URL":["es"]}');
    expect({ ...await ports.loadModule({ root, file: 'copy.mjs' }) }).toEqual({ COPY: { es: { Save: 'Guardar' } } });
    expect(await ports.readJson({ root, file: 'allowlist.json' })).toEqual({ URL: ['es'] });
  });

  it('passes the absolute catalog path to an injected host loader', async () => {
    const { root, ports } = workspace();
    writeFileSync(join(root, 'loader.mjs'), 'export async function loadCatalogModule({ file }) { return { file }; }');
    expect(await ports.loadModule({ root, file: 'copy-i18n.ts', loader: 'loader.mjs' })).toEqual({ file: join(root, 'copy-i18n.ts') });
  });

  it('rejects an adapter with no loader export or an invalid module result', async () => {
    const { root, ports } = workspace();
    writeFileSync(join(root, 'bad.mjs'), 'export const other = 1;');
    writeFileSync(join(root, 'invalid.mjs'), 'export function loadCatalogModule() { return null; }');
    await expect(ports.loadModule({ root, file: 'x.ts', loader: 'bad.mjs' })).rejects.toThrow('loader-export-required');
    await expect(ports.loadModule({ root, file: 'x.ts', loader: 'invalid.mjs' })).rejects.toThrow('invalid-loader-result');
  });
});
