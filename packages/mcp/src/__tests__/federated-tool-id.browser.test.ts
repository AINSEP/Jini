import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { expect, it } from 'vitest';

it('publishes the federated tool id prefix from an entry that bundles for a browser with no Node module', async () => {
  const root = resolve(__dirname, '../..');
  const { exports, jini } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  const source = exports['./federated-tool-id'].import.replace('./dist/', 'src/').replace(/\.js$/, '.ts');
  // `platform: 'browser'` fails the build on any Node built-in in the import graph.
  const bundle = await build({ entryPoints: [resolve(root, source)], bundle: true, platform: 'browser', format: 'esm', write: false, metafile: true });
  expect(bundle.outputFiles[0]!.text).toContain('mcp__');
  expect(Object.keys(bundle.metafile.inputs)).toHaveLength(2);
  expect(jini.entries['./federated-tool-id']).toBe('universal');
});
