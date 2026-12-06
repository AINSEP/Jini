import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { findErrorGateViolations } from '../check-error-gate.mjs';

it('rejects floating, callback-returned and synchronously thrown work without banning supervised callbacks', async ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), 'jini-entrypoint-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const packageDir = join(root, 'packages/daemon');
  mkdirSync(join(packageDir, 'src'), { recursive: true });
  writeFileSync(join(packageDir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022' }, include: ['src'] }));
  const file = 'packages/daemon/src/timers.ts';
  writeFileSync(join(root, file), [
    'declare const refresh: () => Promise<void>;',
    'declare const observed: (required: { promise: Promise<void> }) => void;',
    'declare const bus: { on(event: string, callback: () => unknown): void };',
    'declare const queue: { enqueue(callback: () => Promise<void>): Promise<void> }; declare const clock: { setTimeout(callback: () => void, ms: number): void };',
    'async function run() {',
    '  void refresh();',
    '  bus.on("event", () => refresh());',
    '  bus.on("event", () => { throw new Error("timer failed"); });',
    '  clock.setTimeout(async () => { await refresh(); }, 3);',
    '  function update() { return refresh(); }',
    '  bus.on("event", update);',
    '  bus.on("event", () => { observed({ promise: refresh() }); });',
    '  await queue.enqueue(() => refresh());',
    '}',
  ].join('\n'));
  const entries = await findErrorGateViolations({}, { root });
  expect(entries).toContainEqual({ file, rule: 'no-floating-promises', value: 1, lines: [6] });
  expect(entries).toContainEqual({ file, rule: 'no-misused-promises', value: 1, lines: [9] });
  expect(entries).toContainEqual({ file, rule: 'detached-entrypoint', value: 4, lines: [7, 8, 9, 11] });
  await expect(findErrorGateViolations({}, { root, files: [file] })).resolves.toEqual([]);
});
