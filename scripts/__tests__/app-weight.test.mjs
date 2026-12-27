import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { firstLoadNames, weighApp, weightTable } from '../../packages/devops/bin/app-weight.mjs';

const html = '<script type="module" src="/assets/index.js"></script><link rel="stylesheet" href="/assets/index.css">';
const limits = { firstLoadBytes: 150, largestScriptBytes: 200, allScriptBytes: 300 };

function weigh(main, lazy) {
  return weighApp({ firstLoad: firstLoadNames({ html }), limits, files: [
    { name: 'index.js', bytes: main }, { name: 'index.css', bytes: 50 },
    { name: 'lazy.js', bytes: lazy }, { name: 'lazy.js.map', bytes: 9999 },
  ] });
}

const over = (main, lazy) => weigh(main, lazy).filter(row => row.over).map(row => row.measure);

test('passes at the limit and ignores source maps', () => {
  assert.deepEqual(over(100, 200), []);
});

test('checks the first download, largest script, and sum of scripts independently', () => {
  assert.deepEqual(over(101, 10), ['firstLoadBytes']);
  assert.deepEqual(over(10, 201), ['largestScriptBytes']);
  assert.deepEqual(over(150, 200), ['firstLoadBytes', 'allScriptBytes']);
});

test('fails closed on an incomplete or invalid budget and missing assets', () => {
  const input = { files: [{ name: 'a.js', bytes: 1 }], firstLoad: ['a.js'], limits };
  assert.throws(() => weighApp({ ...input, limits: { ...limits, typo: 1 } }), /Unknown limits: typo/);
  assert.throws(() => weighApp({ ...input, limits: { firstLoadBytes: 1 } }), /largestScriptBytes/);
  assert.throws(() => weighApp({ ...input, limits: { ...limits, largestScriptBytes: Infinity } }), /largestScriptBytes/);
  assert.throws(() => weighApp({ ...input, firstLoad: [] }), /none named/);
  assert.throws(() => weighApp({ ...input, firstLoad: ['gone.js'] }), /gone.js/);
});

test('counts a referenced asset once and supports alternate asset URL prefixes', () => {
  const html = '<link rel="modulepreload" href="./build/chunks/a.mjs?v=1"><script src="./build/chunks/a.mjs"></script>';
  assert.deepEqual(firstLoadNames({ html, assetsPrefix: './build/' }), ['chunks/a.mjs']);
});

test('reports the over-budget measure in the table', () => {
  assert.match(weightTable({ rows: weigh(101, 10) }), /\| firstLoadBytes \| 0.00 MB \| 0.00 MB \| OVER \|/);
});

test('runs against a consumer build and exits nonzero when the budget fails', () => {
  const dist = mkdtempSync(join(process.cwd(), '.download-budget-'));
  try {
    mkdirSync(join(dist, 'assets', 'chunks'), { recursive: true });
    writeFileSync(join(dist, 'index.html'), html);
    writeFileSync(join(dist, 'assets', 'index.js'), '123');
    writeFileSync(join(dist, 'assets', 'index.css'), '12');
    writeFileSync(join(dist, 'assets', 'chunks', 'lazy.js'), '1234');
    const limitsFile = join(dist, 'budget.json');
    const script = fileURLToPath(new URL('../../packages/devops/bin/app-weight.mjs', import.meta.url));
    const run = () => execFileSync(process.execPath, [script, dist, limitsFile], { encoding: 'utf8', stdio: 'pipe' });
    writeFileSync(limitsFile, JSON.stringify({ limits: { firstLoadBytes: 5, largestScriptBytes: 4, allScriptBytes: 7 } }));
    assert.match(run(), /allScriptBytes.*ok/);
    writeFileSync(limitsFile, JSON.stringify({ limits: { firstLoadBytes: 5, largestScriptBytes: 4, allScriptBytes: 6 } }));
    assert.throws(run, { status: 1, stderr: 'Download budget exceeded. Defer code or content until it is needed. Document any justified limit increase in the pull request.\n' });
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
});
