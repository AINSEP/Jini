import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const packageUrl = new URL('../package.json', import.meta.url);
const manifest = JSON.parse(readFileSync(packageUrl, 'utf8'));
const bin = fileURLToPath(new URL(manifest.bin['jini-check-package-lock'], packageUrl));
const registry = 'https://packages.example.test/npm';
const run = (...args) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8' });

test('CLI accepts only approved package locks and does not echo rejected URLs', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'package-lock-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lockPath = join(dir, 'package-lock.json');
  const writeLock = (resolved) => writeFileSync(lockPath, JSON.stringify({
    lockfileVersion: 3, packages: { '': {}, 'node_modules/pkg': { resolved } },
  }));
  writeLock(`${registry}/pkg.tgz`);
  assert.equal(run(lockPath, '--registry', registry, '--required-package', 'pkg').status, 0);
  writeLock('https://secret:token@elsewhere.example.test/pkg.tgz');
  const denied = run(lockPath, '--registry', registry);
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /approved registry/);
  assert.doesNotMatch(denied.stderr, /secret|token|elsewhere/);
});

test('CLI refuses missing allowlists, bad arguments and unreadable files', () => {
  assert.equal(run('package-lock.json').status, 2);
  assert.equal(run('--unexpected').status, 2);
  const missing = run('missing-package-lock.json', '--registry', registry);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /Could not read/);
});
