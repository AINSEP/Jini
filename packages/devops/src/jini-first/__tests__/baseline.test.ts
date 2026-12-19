import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
