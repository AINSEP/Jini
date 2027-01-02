import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { generateCapabilities } from '../generate-capabilities.js';

it('lists a dependency that is only located with import.meta.resolve', () => {
  const root = mkdtempSync(join(tmpdir(), 'jini-generate-capabilities-'));
  try {
    const source = join(root, 'packages/sample/src');
    mkdirSync(source, { recursive: true });
    for (const doc of ['CAPABILITIES.md', 'CAPABILITIES-INDEX.md']) writeFileSync(join(root, doc), '');
    writeFileSync(join(root, 'packages/sample/package.json'), JSON.stringify({ name: '@jini-ai/sample', exports: { '.': './dist/index.js' },
      dependencies: { '@scope/plugin': '1', engine: '1', computed: '1', quoted: '1', other: '1' } }));
    writeFileSync(join(source, 'index.ts'), "export * from './run.js';\n");
    writeFileSync(join(source, 'run.ts'), [
      "export const manifest = load(() => import.meta.resolve('engine/package.json'));",
      'export const plugin = import.meta.resolve(`@scope/plugin`);',
      "const name = 'computed'; export const unknown = import.meta.resolve(name);",
      "// import.meta.resolve('quoted')",
      "export const local = paths.resolve('other');",
    ].join('\n'));
    expect(JSON.parse(generateCapabilities(root))).toMatchObject([{ entryPoint: '@jini-ai/sample', wraps: ['@scope/plugin', 'engine'] }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
