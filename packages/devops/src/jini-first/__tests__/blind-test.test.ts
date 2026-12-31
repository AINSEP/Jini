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
const exception = { path: 'capture.ts', reason: 'Needs background capture', jiniGap: 'https://example.test/issues/1', expires: '2099-01-01' };
const labelEvents = [{ event: 'labeled', actor: { login: 'steward', id: 42 }, label: { name: 'jini-gap-approved' } }];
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

it('requires a base-registered gap and a label applied by an owner', () => {
  write('jini-first.guard.json', JSON.stringify({ ownerIds: [42] }));
  write('jini-first.allow.json', JSON.stringify([exception]));
  const base = commit('allowlist exists');
  write('jini-gaps.json', JSON.stringify([{ ...exception, entryPoint }]));
  write('capture.ts', '// jini-gap: approved\n' + source);
  commit('feature\n\nJini-Gap: approved');
  expect(check(root, base, matcher).map(item => item.rule)).toEqual(['allowlist', 'capability']);
  expect(check(root, base, matcher, labelEvents).map(item => item.rule)).toEqual(['capability']);

  // Approve the gap independently of the feature commit.
  git('checkout', '--detach', base);
  write('jini-gaps.json', JSON.stringify([{ ...exception, entryPoint }]));
  const approvedBase = commit('register missing feature');
  git('checkout', 'main');
  expect(check(root, approvedBase, matcher).map(item => item.rule)).toEqual(['capability']);
  expect(check(root, approvedBase, matcher, [{ ...labelEvents[0]!, actor: { id: 7 } }]).map(item => item.rule))
    .toEqual(['capability']);
  expect(check(root, approvedBase, matcher, labelEvents)).toEqual([]);
  expect(check(root, approvedBase, matcher, [...labelEvents, { ...labelEvents[0]!, event: 'unlabeled' }])
    .map(item => item.rule)).toEqual(['capability']);
});

it.each(['JINI GAP', 'JINI GAP: no screen capture export yet'])('accepts the gap trailer "%s" only when an approved base gap covers a finding', (trailer) => {
  write('jini-first.guard.json', JSON.stringify({ ownerIds: [42] }));
  write('jini-first.allow.json', JSON.stringify([exception]));
  const base = commit('set review policy');
  write('jini-gaps.json', JSON.stringify([{ ...exception, entryPoint }]));
  write('capture.ts', source);
  commit(`add feature\n\nJini-check: ${trailer}`);

  expect(check(root, base, matcher, labelEvents).map(item => item.rule)).toEqual(['trailer', 'capability']);

  git('checkout', '--detach', base);
  write('jini-gaps.json', JSON.stringify([{ ...exception, entryPoint }]));
  const registered = commit('register gap');
  git('checkout', 'main');

  expect(check(root, registered, matcher, labelEvents)).toEqual([]);
  expect(check(root, registered, matcher).map(item => item.rule)).toEqual(['trailer', 'capability']);
});

it('requires import evidence for an ordinary trailer without a gap', () => {
  const base = commit('initial tree');
  write('consumer.ts', 'export const localValue = 1;');
  commit(`add local source\n\nJini-Check: ${entryPoint}`);

  expect(check(root, base, matcher).map(item => item.message)).toEqual([
    `Jini-Check: ${entryPoint} needs an added import in the PR diff`,
  ]);
});

it('uses base guard data and requires real added imports for trailers', () => {
  write('jini-first.guard.json', JSON.stringify({ baseline: ['capture.ts'], ownerIds: [42] }));
  write('capture.ts', 'export const local = 1;');
  const base = commit('policy');
  write('jini-first.guard.json', JSON.stringify({ baseline: [], ownerIds: [7] }));
  write('jini-first.allow.json', JSON.stringify([exception]));
  write('capture.ts', "// import { usePushToTalk } from '@jini-ai/voice/react'\n" + source);
  commit('feature\n\nJini-Check: @jini-ai/voice/react');
  expect(check(root, base, matcher).map(item => [item.path, item.rule])).toEqual([
    ['jini-first.allow.json', 'allowlist'],
    ['jini-first.guard.json', 'allowlist'],
    ['HEAD', 'trailer'],
    ['capture.ts', 'baseline'],
  ]);
  write('consumer.ts', "import { usePushToTalk } from '@jini-ai/voice/react';\nusePushToTalk();");
  commit('use the shared capability');
  expect(check(root, base, matcher, labelEvents).map(item => item.rule)).toEqual(['baseline']);
});

it('requires the trusted bootstrap owner to approve the first guard file', () => {
  const base = commit('initial tree');
  write('jini-first.guard.json', JSON.stringify({ ownerIds: [7], baseline: ['capture.ts'] }));
  commit('add guard policy');
  const proposedOwnerEvents = [{ ...labelEvents[0]!, actor: { id: 7 } }];
  const required = [['jini-first.guard.json', 'allowlist']];

  expect(check(root, base, matcher, [], 42).map(item => [item.path, item.rule])).toEqual(required);
  expect(check(root, base, matcher, proposedOwnerEvents, 42).map(item => [item.path, item.rule])).toEqual(required);
  expect(check(root, base, matcher, labelEvents).map(item => [item.path, item.rule])).toEqual(required);
  expect(check(root, base, matcher, labelEvents, 42)).toEqual([]);
});

it('limits bootstrap approval to adding the guard file', () => {
  const base = commit('initial tree');
  write('jini-first.guard.json', JSON.stringify({ ownerIds: [42] }));
  write('jini-first.allow.json', JSON.stringify([exception]));
  write('capture.ts', source);
  commit('propose policy and new source');

  expect(check(root, base, matcher, labelEvents, 42).map(item => [item.path, item.rule])).toEqual([
    ['jini-first.allow.json', 'allowlist'],
    ['capture.ts', 'capability'],
  ]);
});

it.each([{ ownerIds: [7] }, {}, undefined])('requires base-owner approval for owner changes to %j', proposed => {
  write('jini-first.guard.json', JSON.stringify({ ownerIds: [42] }));
  const base = commit('set trusted owners');
  // Removing the file also removes its owner list.
  if (proposed === undefined) rmSync(join(root, 'jini-first.guard.json'));
  else write('jini-first.guard.json', JSON.stringify(proposed));
  commit('change owners');

  const proposedOwnerEvents = [{ ...labelEvents[0]!, actor: { id: 7 } }];
  const required = [['jini-first.guard.json', 'allowlist']];
  expect(check(root, base, matcher).map(item => [item.path, item.rule])).toEqual(required);
  expect(check(root, base, matcher, proposedOwnerEvents, 7).map(item => [item.path, item.rule])).toEqual(required);
  expect(check(root, base, matcher, labelEvents)).toEqual([]);
});

it('uses the exact base owner list when it changed after the branch point', () => {
  write('jini-first.guard.json', JSON.stringify({ ownerIds: [42] }));
  const ancestor = commit('set original owners');
  write('jini-first.guard.json', JSON.stringify({ ownerIds: [7] }));
  commit('propose a new owner');

  git('checkout', '--detach', ancestor);
  write('jini-first.guard.json', JSON.stringify({ ownerIds: [11] }));
  const base = commit('update the base owner independently');
  git('checkout', 'main');

  expect(check(root, base, matcher, labelEvents).map(item => item.rule)).toEqual(['allowlist']);
  expect(check(root, base, matcher, [{ ...labelEvents[0]!, actor: { id: 11 } }])).toEqual([]);
});
