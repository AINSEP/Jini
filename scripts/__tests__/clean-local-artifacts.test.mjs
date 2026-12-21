import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../clean-local-artifacts.mjs', import.meta.url));

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', ...args], {
    cwd, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function age(path, days) {
  if (lstatSync(path).isDirectory()) {
    for (const child of readdirSync(path)) age(join(path, child), days);
  }
  const date = new Date(Date.now() - days * 86_400_000);
  utimesSync(path, date, date);
}

function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'local-artifacts-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = join(dir, 'repo');
  const scratch = join(repo, 'ADS-memory', '.local-artifacts', 'handoff');
  const artifacts = join(repo, '.artifacts');
  mkdirSync(scratch, { recursive: true });
  mkdirSync(artifacts);
  git(repo, 'init', '-b', 'main');
  return { dir, repo, scratch, artifacts };
}

function cloneWithWork({ dir, scratch }) {
  const remote = join(dir, 'remote');
  mkdirSync(remote);
  git(remote, 'init', '-b', 'main');
  writeFileSync(join(remote, 'source.txt'), 'remote content\n');
  git(remote, 'add', '.');
  git(remote, 'commit', '-m', 'remote commit');
  const clone = join(scratch, 'clone');
  git(scratch, 'clone', remote, clone);
  writeFileSync(join(clone, 'source.txt'), 'unpushed content\n');
  git(clone, 'commit', '-am', 'unpushed commit');
  writeFileSync(join(clone, 'source.txt'), 'staged content\n');
  git(clone, 'add', '.');
  writeFileSync(join(clone, 'source.txt'), 'worktree content\n');
  writeFileSync(join(clone, 'untracked file.bin'), Buffer.from([0, 17, 255]));
  age(clone, 4);
  return { clone, remote };
}

function cleanup(repo, ...args) {
  const result = spawnSync(process.execPath, [script, '--repo', repo, '--json', ...args], { encoding: 'utf8' });
  assert.ifError(result.error);
  assert.ok(result.stdout, result.stderr);
  return { status: result.status, stderr: result.stderr, report: JSON.parse(result.stdout) };
}

test('previews first, salvages local Git work, and applies retention in both scratch roots', (t) => {
  const paths = fixture(t);
  const { dir, repo, scratch, artifacts } = paths;
  const { clone, remote } = cloneWithWork(paths);
  mkdirSync(join(clone, 'recent-empty-folder'));
  const old = join(scratch, 'old.PNG');
  const recent = join(artifacts, 'recent.png');
  const tracked = join(artifacts, 'tracked.png');
  const notes = join(artifacts, 'notes.md');
  const cache = join(artifacts, 'node_modules');
  mkdirSync(cache);
  writeFileSync(join(cache, 'cache.bin'), 'cache');
  age(cache, 4);
  writeFileSync(old, 'old');
  writeFileSync(recent, 'recent');
  writeFileSync(tracked, 'tracked');
  writeFileSync(notes, 'lessons');
  age(old, 15);
  age(tracked, 15);
  age(notes, 31);
  git(repo, 'add', '-f', tracked);

  const preview = cleanup(repo);
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(preview.report.dryRun, true);
  assert.deepEqual(preview.report.notes, [notes]);
  assert.ok(preview.stderr.includes(JSON.stringify(notes)));
  for (const path of [clone, old, recent, tracked, notes, cache]) assert.ok(existsSync(path));
  assert.ok(!existsSync(join(dir, 'jini-backups')));

  const applied = cleanup(repo, '--apply');
  assert.equal(applied.status, 0, JSON.stringify(applied.report.errors));
  assert.equal(applied.report.dryRun, false);
  assert.deepEqual(applied.report.bytesByCategory, { clones: preview.report.bytesByCategory.clones, caches: 5, media: 3, notes: 7 });
  assert.ok(applied.report.bytesByCategory.clones > 0);
  for (const path of [clone, old, notes, cache]) assert.ok(!existsSync(path));
  for (const path of [recent, tracked]) assert.ok(existsSync(path));

  const saved = applied.report.items.find(({ category }) => category === 'clones').salvage;
  assert.match(saved, /jini-backups[/\\]artifact-salvage-\d{4}-\d{2}-\d{2}[/\\]clone\.patch$/);
  const patch = readFileSync(saved, 'utf8');
  const [commits, work] = patch.split('\n# WORKTREE (relative to HEAD)\n');
  const [worktree, remaining] = work.split('\n# INDEX (relative to HEAD)\n');
  const [staged, untracked] = remaining.split('\n# UNTRACKED\n');
  const restored = join(dir, 'restored');
  git(dir, 'clone', remote, restored);
  for (const [name, content] of Object.entries({ commits, worktree, staged, untracked })) {
    writeFileSync(join(dir, name + '.patch'), content);
  }
  git(restored, 'am', join(dir, 'commits.patch'));
  assert.match(git(restored, 'log', '-1', '--format=%s').toString(), /^unpushed commit/);
  git(restored, 'apply', '--cached', join(dir, 'staged.patch'));
  assert.equal(git(restored, 'show', ':source.txt').toString(), 'staged content\n');
  git(restored, 'apply', join(dir, 'worktree.patch'), join(dir, 'untracked.patch'));
  assert.equal(readFileSync(join(restored, 'source.txt'), 'utf8'), 'worktree content\n');
  assert.deepEqual(readFileSync(join(restored, 'untracked file.bin')), Buffer.from([0, 17, 255]));
});

test('refuses an external symlink and keeps a clone when its backup destination is unsafe', (t) => {
  const paths = fixture(t);
  const { dir, repo, scratch, artifacts } = paths;
  const { clone } = cloneWithWork(paths);
  const outside = join(dir, 'keep.png');
  writeFileSync(outside, 'outside');
  age(outside, 40);
  const escape = join(scratch, basename(outside));
  symlinkSync(outside, escape);
  symlinkSync(artifacts, join(dir, 'jini-backups'), 'dir');

  const applied = cleanup(repo, '--apply');
  assert.equal(applied.status, 1);
  assert.deepEqual(applied.report.errors.map(({ code, path }) => [code, path]), [
    ['E_OUTSIDE_SCOPE', escape], ['E_SALVAGE_FAILED', clone],
  ]);
  assert.equal(applied.report.bytesByCategory.clones, 0);
  assert.equal(readFileSync(outside, 'utf8'), 'outside');
  assert.ok(lstatSync(escape).isSymbolicLink());
  assert.equal(readFileSync(join(clone, 'source.txt'), 'utf8'), 'worktree content\n');
  assert.deepEqual(readdirSync(artifacts), []);
});

test('cleans old untracked caches in a recent clone and keeps tracked caches and notes', (t) => {
  const paths = fixture(t);
  const { repo } = paths;
  const { clone } = cloneWithWork(paths);
  const cache = join(clone, 'node_modules');
  const trackedCache = join(clone, 'dist');
  mkdirSync(cache);
  mkdirSync(trackedCache);
  writeFileSync(join(cache, 'cache.bin'), 'cache');
  writeFileSync(join(trackedCache, 'tracked.bin'), 'tracked');
  writeFileSync(join(clone, 'old.md'), 'work in an active checkout');
  git(clone, 'add', '-f', join(trackedCache, 'tracked.bin'));
  age(cache, 4);
  age(trackedCache, 4);
  age(join(clone, 'old.md'), 31);

  const applied = cleanup(repo, '--apply');
  assert.equal(applied.status, 0, JSON.stringify(applied.report.errors));
  assert.equal(applied.report.bytesByCategory.clones, 0);
  assert.equal(applied.report.bytesByCategory.caches, 5);
  assert.ok(!existsSync(cache));
  assert.ok(existsSync(join(trackedCache, 'tracked.bin')));
  assert.ok(existsSync(join(clone, 'old.md')));
});

test('preserves a stale clone when its index hides an edit from Git diff', (t) => {
  const paths = fixture(t);
  const { clone } = cloneWithWork(paths);
  git(clone, 'update-index', '--assume-unchanged', 'source.txt');
  age(clone, 4);

  const applied = cleanup(paths.repo, '--apply');
  assert.equal(applied.status, 1);
  assert.deepEqual(applied.report.errors.map(({ code, path }) => [code, path]), [
    ['E_SALVAGE_FAILED', clone],
  ]);
  assert.equal(readFileSync(join(clone, 'source.txt'), 'utf8'), 'worktree content\n');
});

test('reports an invalid repository path as a structured scope error', (t) => {
  const { dir } = fixture(t);
  const result = cleanup(dir, '--apply');
  assert.equal(result.status, 1);
  assert.deepEqual(result.report.errors.map(({ code, path }) => [code, path]), [
    ['E_OUTSIDE_SCOPE', dir],
  ]);
});
