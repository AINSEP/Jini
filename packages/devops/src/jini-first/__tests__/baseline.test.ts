import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { check } from '../check.js';
import { createCapabilityMatcher, loadCapabilities } from '../index.js';

const matcher = createCapabilityMatcher(loadCapabilities());
const entryPoint = '@jini-ai/voice/react';
const source = 'export function usePushToTalk() {}';
let root: string;

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function write(path: string, text: string): void {
  writeFileSync(join(root, path), text);
}

function commit(message: string): string {
  git('add', '.');
  git('-c', 'user.name=Guard Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', message);
  return git('rev-parse', 'HEAD');
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'jini-first-blind-'));
  git('init', '-b', 'main');
  write('package.json', '{}');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('rejects a new generic export in a copied file while allowing old exports and local edits', () => {
  write('capture.ts', 'export function createNoteStore() {}');
  write('jini-first.guard.json', JSON.stringify({ copies: ['capture.ts'] }));
  const base = commit('establish copy list');
  write('capture.ts', 'export function createNoteStore() { return 1; }\nexport const localValue = 2;');
  commit('edit old export');
  expect(check(root, base, matcher)).toEqual([]);
  write('capture.ts', 'export function createNoteStore() { return 1; }\n// ' + source
    + '\nexport const localValue = 2, usePushToTalk = () => {};');
  commit('grow copied source');
  expect(check(root, base, matcher).map(item => [item.rule, item.entryPoint])).toEqual([['baseline', entryPoint]]);
});

it('freezes production source per file in copied directories using the base policy', () => {
  mkdirSync(join(root, 'copied'));
  write('copied/stable.ts', 'export const value = 1;');
  write('copied/long.ts', 'export const a = 1;\nexport const b = 2;');
  write('jini-first.guard.json', JSON.stringify({ copies: ['copied/'], freezeCopies: true }));
  const base = commit('freeze copy directory');

  write('copied/stable.ts', 'export const value = 2;\n');
  write('copied/stable.test.ts', 'console.log(1);');
  commit('change existing source without growth');
  expect(check(root, base, matcher)).toEqual([]);

  write('copied/long.ts', 'export const a = 1;');
  write('copied/stable.ts', 'export const value = 2;\nexport const value2 = 3;');
  write('copied/extra.ts', 'export const extra = 4;');
  write('jini-first.guard.json', JSON.stringify({ copies: [], freezeCopies: false }));
  commit('grow copied source and remove the head policy');
  expect(check(root, base, matcher)).toEqual([
    {
      path: 'jini-first.guard.json', rule: 'allowlist',
      message: 'jini-first.guard.json: new exceptions need the owner-applied jini-gap-approved PR label',
    },
    ...['copied/extra.ts', 'copied/stable.ts'].map(path => ({
      path, rule: 'baseline', message: `${path}: copied source grew. Use the shared implementation before adding more source here.`,
    })),
  ]);
});

it('checks new source names and exports while grandfathering existing names', () => {
  write('scheduler.ts', 'export const parseCron = () => 1;');
  write('pdf-tools.cjs', 'module.exports = { local() {} };');
  const base = commit('existing source');

  write('scheduler.ts', 'export const parseCron = () => 2, mergePdfs = () => [];');
  write('parse-cron.ts', 'const schedule = () => null;');
  write('pdf-tools.cjs', 'module.exports = { local() {}, mergePdfs() {} };');
  write('cron-settings.ts', 'export function parseCronSettings() {}');
  write('settings.ts', 'const config = { parseCron: false, mergePdfs: false };');
  write('shared.ts', "export { parseCron } from '@jini-ai/core/routine-schedule';");
  commit('add source');

  expect(check(root, base, matcher).map(item => [item.path, item.entryPoint])).toEqual([
    ['parse-cron.ts', '@jini-ai/core/routine-schedule'],
    ['pdf-tools.cjs', '@jini-ai/file-processor/write/pdf'],
    ['scheduler.ts', '@jini-ai/file-processor/write/pdf'],
  ]);
});
