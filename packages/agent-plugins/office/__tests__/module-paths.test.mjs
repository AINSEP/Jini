import assert from 'node:assert/strict';
import test from 'node:test';
import { readAgentPluginAsset, readAgentPluginHtmlFragment } from '@jini-ai/agent-plugins/html-fragment';

async function serve(source) {
  const files = { 'page.html': '<div data-assets="main.mjs"></div>', 'main.mjs': source };
  const plugin = { pluginId: 'test', packageRoot: '/test', readPageText: async ({ filename }) => files[filename] };
  await readAgentPluginHtmlFragment({ plugin, entryPath: 'page.html' });
  return new TextDecoder().decode((await readAgentPluginAsset({ plugin, assetPath: 'main.js' })).body);
}

test('renames module imports that follow regex literals and nested template strings', async () => {
  const before = [
    String.raw`const remote = /^Error invoking remote method '[^']+': Error: /u;`,
    'const nested = `a ${`b ${"c"} \' d`} e`;',
  ];
  const untouched = [
    `const text = "import('./text.mjs')";`,
    "// import './comment.mjs'",
    "/* export * from './block.mjs' */",
    "import 'pkg/base.mjs';",
    "const later = name => import('./' + name + '.mjs');",
  ];
  const renamed = [
    "import { a } from './a.mjs';",
    "export * from '../common.mjs';",
    'const lazy = () => import("./chunk-AB.bundle.mjs");',
    "const query = () => import( './q.mjs?x=1' );",
  ];
  assert.equal(
    await serve([...before, ...untouched, ...renamed].join('\n')),
    [...before, ...untouched, ...renamed.map(line => line.replace('.mjs', '.js'))].join('\n'),
  );
});

test('refuses a module it cannot parse instead of serving it unrenamed', async () => {
  await assert.rejects(serve("import './a.mjs';\nconst broken = 'never closed"), /cannot parse module main\.mjs/);
});
