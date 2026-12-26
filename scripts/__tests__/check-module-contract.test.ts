import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { checkModuleContract, inspectModuleContract } from '../check-module-contract.js';

const file = 'packages/demo/src/registry.ts';
const tool = 'packages/demo/src/tools/sub/read.ts';
const inspect = (source: string, path = file) => inspectModuleContract({ file: path, source });

test('checks each registry implementation even beside a compliant factory', () => {
  const source = `
    import { createProviderRegistry as compose } from '@jini-ai/core/provider-registry';
    export function createGoodRegistry() { return compose({contract: 'good'}); }
    export class GoodRegistry { entries = core.createProviderRegistry({contract:'good'}); }
    // class NoiseRegistry {}
    const label = 'function createNoiseRegistry() {}';
    export function createBadRegistry() { /* createProviderRegistry() */ return new Map(); }
    export const createOtherRegistry = () => new Map();
    export class BadRegistry { entries = new Map(); }
    const AlsoBadRegistry = class {};
    const api = { createPrivateRegistry() { return {}; } };
  `;
  expect(inspect(source)).toEqual(['createBadRegistry', 'createOtherRegistry', 'BadRegistry', 'AlsoBadRegistry', 'createPrivateRegistry']
    .map(name => `${file}#registry ${name}`));
  expect(inspect(source, 'packages/core/src/provider-registry.ts')).toEqual([]);
  expect(inspect('function createProviderRegistry() { return {}; }')).toEqual([`${file}#registry createProviderRegistry`]);
});

test('a string under a registry factory name is member data, not a registry declaration', () => {
  const source = `
    const shape = { createRendererRegistry: 'function', 'createPanelRegistry': "function" };
    const api = { createBadRegistry: () => ({}) };
  `;
  expect(inspect(source)).toEqual([`${file}#registry createBadRegistry`]);
});

test('catches type, lazy, re-export and CommonJS adapter imports only under tools/', () => {
  const source = `
    import type { A } from '../adapters/a.js';
    export { B } from '@jini-ai/demo/adapters/b';
    const load = () => import('../../adapters/c.js');
    const d = require('../adapters/d.cjs');
    type E = import('../adapters/e.js').Entry;
    import { port } from '../ports/read.js';
    // import '../adapters/noise.js';
    const message = "import('../adapters/ignored.js')";
  `;
  expect(inspect(source, tool)).toEqual([
    '../adapters/a.js', '@jini-ai/demo/adapters/b', '../../adapters/c.js', '../adapters/d.cjs', '../adapters/e.js',
  ].map(spec => `${tool}#adapter ${spec}`));
  expect(inspect(source, 'packages/demo/src/adapters/index.ts')).toEqual([]);
  expect(inspect(source, 'packages/demo/src/my-tools/index.ts')).toEqual([]);
});

test('rejects new, stale and inflated exceptions, including edits committed on the branch', () => {
  const repoRoot = mkdtempSync(join(tmpdir(), 'module-contract-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repoRoot, stdio: 'pipe' });
  function write(path: string, contents: string): void {
    mkdirSync(dirname(join(repoRoot, path)), { recursive: true });
    writeFileSync(join(repoRoot, path), contents);
  }
  function commit(): void {
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgSign=false',
      '-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'Fixture', '-m', 'Co-Authored-By: Codex <noreply@openai.com>');
  }
  const old = 'class OldRegistry {}';
  const row = `${file}#registry OldRegistry`;
  const added = `${file}#registry NewRegistry`;
  const debt = (rows: string[]) => write('scripts/module-contract-baseline.json', JSON.stringify(rows));
  const check = (baseRef = 'HEAD') => checkModuleContract({ repoRoot }, { baseRef });
  const report = vi.spyOn(console, 'info').mockImplementation(() => {});
  try {
    git('init', '--quiet');
    write(file, old);
    commit();
    debt([row]);
    expect(check()).toEqual([]);
    expect(report).toHaveBeenCalledExactlyOnceWith(
      `[guard] R17-module-contract existing (1) from scripts/module-contract-baseline.json:\n  ${row}`,
    );
    write(file, old + ' function nested() { class OldRegistry {} }');
    expect(check().map(v => v.reason)).toEqual(['Compose createProviderRegistry or move adapter imports out of tools: registry OldRegistry']);
    debt([row, row]);
    expect(check().map(v => v.reason)).toEqual(['Cannot grow scripts/module-contract-baseline.json against the trusted base: registry OldRegistry']);
    debt([row]);
    write(file, old + ' class NewRegistry {}');
    expect(check().map(v => v.reason)).toEqual(['Compose createProviderRegistry or move adapter imports out of tools: registry NewRegistry']);
    debt([row, added]);
    expect(check().map(v => v.reason)).toEqual(['Cannot grow scripts/module-contract-baseline.json against the trusted base: registry NewRegistry']);
    write(file, old);
    debt([row]);
    commit();
    write(file, 'class NewRegistry {}');
    debt([added]);
    commit();
    expect(check('HEAD^').map(v => v.reason)).toEqual(['Cannot grow scripts/module-contract-baseline.json against the trusted base: registry NewRegistry']);
    write(file, '');
    expect(check().map(v => v.reason)).toEqual(['Remove stale row from scripts/module-contract-baseline.json: registry NewRegistry']);
    debt([]);
    expect(check()).toEqual([]);
    write(tool, "import '../../adapters/new.js';");
    expect(check()).toEqual([{ rule: 'R17-module-contract', file: tool,
      reason: 'Compose createProviderRegistry or move adapter imports out of tools: adapter ../../adapters/new.js' }]);
  } finally {
    report.mockRestore();
    rmSync(repoRoot, { recursive: true, force: true });
  }
}, 30_000);

test('ignores generated plugin bundles while checking tracked source with the same content', () => {
  const repoRoot = mkdtempSync(join(tmpdir(), 'module-contract-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repoRoot, stdio: 'pipe' });
  function write(path: string, contents: string): void {
    mkdirSync(dirname(join(repoRoot, path)), { recursive: true });
    writeFileSync(join(repoRoot, path), contents);
  }

  const generated = 'packages/provider-plugins/plugins/observability-opentelemetry/0.7.28/server/index.mjs';
  const tracked = 'packages/provider-plugins/src/index.mjs';
  const source = 'class ObservableRegistry {}';
  try {
    git('init', '--quiet');
    write('packages/provider-plugins/.gitignore', '/plugins/\n');
    write('scripts/module-contract-baseline.json', '[]');
    write(generated, source);
    write(tracked, source);
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgSign=false',
      '-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'Fixture');
    git('check-ignore', generated);
    git('ls-files', '--error-unmatch', tracked);

    expect(checkModuleContract({ repoRoot }, { baseRef: 'HEAD', firstCommit: '' })).toEqual([{
      rule: 'R17-module-contract',
      file: tracked,
      reason: 'Compose createProviderRegistry or move adapter imports out of tools: registry ObservableRegistry',
    }]);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});
