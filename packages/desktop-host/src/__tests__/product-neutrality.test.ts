import { test } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
test('new public subpaths have JavaScript and declaration targets', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  for (const [subpath, entry] of Object.entries({ './shutdown': 'shutdown/index', './electron/navigation-policy': 'electron/navigation-policy/index', './electron/updates': 'electron/updates/index', './node-toolchain': 'node-toolchain/index' })) {
    assert.deepEqual(manifest.exports[subpath], { types: `./dist/${entry}.d.ts`, import: `./dist/${entry}.js`, default: `./dist/${entry}.js` });
  }
});
