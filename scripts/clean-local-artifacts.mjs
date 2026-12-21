import { spawnSync } from 'node:child_process';
import {
  closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readlinkSync,
  realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

const DAY = 24 * 60 * 60 * 1000;
const ROOTS = ['ADS-memory/.local-artifacts', '.artifacts'];
const CACHES = new Set(['node_modules', 'dist', '.turbo']);
const MEDIA = new Set(['.png', '.jpg', '.gif', '.webp', '.webm', '.mp4', '.mov']);
const NOTES = new Set(['.md', '.json', '.jsonl', '.log', '.txt']);
const AGE = { clones: 3, caches: 3, media: 14, notes: 30 };
const PATCH_LIMIT = 64 * 1024 * 1024;

// A caller's Git overrides can make a scratch copy appear to have the parent repo's history.
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
gitEnv.GIT_OPTIONAL_LOCKS = '0';

function git(cwd, args, statuses = [0]) {
  const result = spawnSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.quotePath=true', ...args], {
    cwd, env: gitEnv, maxBuffer: PATCH_LIMIT,
  });
  // Git diff --no-index returns 1 for a normal difference.
  if (!statuses.includes(result.status)) {
    throw result.error ?? new Error(result.stderr.toString().trim() || 'Git failed');
  }
  return result.stdout;
}

function nulPaths(buffer) {
  const paths = buffer.toString('utf8');
  // Refuse lossy path decoding, which could hide a tracked or unsaved file.
  if (!Buffer.from(paths).equals(buffer)) throw new Error('Git returned a non-UTF-8 path');
  return paths.split('\0').filter(Boolean);
}

function contains(parent, path) {
  const suffix = relative(parent, path);
  return suffix !== '..' && !suffix.startsWith('..' + sep) && !isAbsolute(suffix);
}

function fail(code, path, message) {
  return Object.assign(new Error(message), { code, path });
}

function statIfPresent(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    // An absent scratch root is normal on a fresh checkout.
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

function plainDirectory(path) {
  const stat = statIfPresent(path);
  // Even an in-scope link can alias another directory and invalidate scope checks.
  if (stat && !stat.isDirectory()) throw fail('E_OUTSIDE_SCOPE', path, 'Expected a real directory');
  return stat;
}

function scratchRoot(repo, name) {
  const path = join(repo, name);
  plainDirectory(dirname(path));
  return plainDirectory(path) ? path : undefined;
}

function indexKey(path) {
  // Protect paths even when Git and a case-insensitive or Unicode-normalizing filesystem disagree.
  return path.normalize('NFC').toLowerCase();
}

function protectTracked(repo, paths = ROOTS) {
  const tracked = new Set();
  const ancestors = new Set();
  const specs = paths.map((path) => ':(icase,literal)' + path);
  for (const name of nulPaths(git(repo, ['ls-files', '--cached', '-z', '--', ...specs]))) {
    const path = join(repo, name);
    tracked.add(indexKey(path));
    for (let parent = dirname(path); parent !== repo; parent = dirname(parent)) {
      ancestors.add(indexKey(parent));
    }
  }
  return { tracked, ancestors };
}

function checkLink(path, root) {
  const target = resolve(dirname(path), readlinkSync(path));
  // Validate both the direct target and its resolution through any further links.
  if (contains(root, target) && contains(root, realpathSync(path))) return;
  throw fail('E_OUTSIDE_SCOPE', path, 'Symlink leaves its scratch root');
}

function inspectLink(path, root) {
  try {
    checkLink(path, root);
  } catch {
    // A dangling or unreadable link cannot be proven to stay inside scratch.
    throw fail('E_OUTSIDE_SCOPE', path, 'Symlink target is outside scratch or cannot be resolved');
  }
}

function inspect(path, root, stat) {
  const result = { bytes: stat.size, newest: stat.mtimeMs, changed: stat.ctimeMs, gitEntries: 0 };
  // Links are leaves. Their targets never contribute to age, size, or removal.
  if (stat.isSymbolicLink()) inspectLink(path, root);
  // Refuse special files because patches cannot reconstruct them.
  if (!(stat.isDirectory() || stat.isFile() || stat.isSymbolicLink())) {
    throw fail('E_OUTSIDE_SCOPE', path, 'Unsupported file type');
  }
  result.gitEntries = Number(basename(path) === '.git');
  // Directory metadata alone does not make an old tree young. Empty trees use their own age.
  if (stat.isDirectory()) return inspectDirectory(path, root, result);
  return result;
}

function inspectDirectory(path, root, result) {
  const names = readdirSync(path);
  // Empty descendants have no files and therefore do not affect a containing tree's age.
  result.newest = -Infinity;
  result.bytes = 0;
  for (const name of names) {
    const child = join(path, name);
    const entry = inspect(child, root, lstatSync(child));
    result.bytes += entry.bytes;
    result.gitEntries += entry.gitEntries;
    result.newest = Math.max(result.newest, entry.newest);
    result.changed = Math.max(result.changed, entry.changed);
  }
  return result;
}

function fileCategory(path) {
  const extension = extname(path).toLowerCase();
  if (MEDIA.has(extension)) return 'media';
  if (NOTES.has(extension)) return 'notes';
  return undefined;
}

function directoryCategory(path) {
  // A repository named dist or node_modules still needs salvage.
  if (statIfPresent(join(path, '.git'))) return 'clones';
  return CACHES.has(basename(path)) ? 'caches' : undefined;
}

function candidateCategory(path, stat) {
  if (stat.isDirectory()) return directoryCategory(path);
  if (stat.isFile()) return fileCategory(path);
  return undefined;
}

function recordError(state, error, path, fallback = 'E_SCAN_FAILED') {
  const code = error.code?.startsWith('E_') ? error.code : fallback;
  state.errors.push({ code, path: error.path ?? path, message: error.message });
}

function scanDirectory(path, root, state) {
  for (const name of readdirSync(path)) {
    const child = join(path, name);
    try {
      scan(child, root, state);
    } catch (error) {
      recordError(state, error, child);
    }
  }
}

function scan(path, root, state) {
  // Staged files and tracked gitlinks belong to the target repository.
  if (state.tracked.has(indexKey(path))) return;
  const stat = lstatSync(path);
  const category = candidateCategory(path, stat);
  // Treat clones as units so retention rules cannot delete individual files from a live clone.
  if (category) return planCandidate(path, root, category, stat, state);
  if (stat.isSymbolicLink()) inspectLink(path, root);
  if (stat.isDirectory()) scanDirectory(path, root, state);
}

function planCandidate(path, root, category, stat, state, owner) {
  // Recursive deletion cannot include a path listed in the target repository's index.
  if (state.ancestors.has(indexKey(path))) return;
  const snapshot = inspect(path, root, stat);
  const newest = snapshot.newest === -Infinity ? stat.mtimeMs : snapshot.newest;
  if (newest >= state.now - AGE[category] * DAY) {
    // A live checkout can still contain stale generated caches. Inspect those separately.
    if (category === 'clones') scanCloneCaches(path, root, state);
    return;
  }
  // Removing a containing directory would bypass its nested repository's own salvage.
  if (snapshot.gitEntries > Number(category === 'clones')) {
    throw fail('E_SALVAGE_FAILED', path, 'Contains a nested repository. Move or save it before cleanup');
  }
  state.candidates.push({ path, root, category, owner, ...snapshot });
}

function scanCloneCaches(clone, root, state) {
  // A linked worktree may have its index and working tree directed elsewhere.
  if (!lstatSync(join(clone, '.git')).isDirectory()) return;
  verifyClone(clone);
  const index = protectTracked(clone, ['.']);
  walkCloneCaches(clone, root, state, clone, index);
}

function walkCloneCaches(path, root, state, clone, index) {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    // Git metadata and symlinks are leaves for cache discovery.
    if (!entry.isDirectory() || entry.name === '.git') continue;
    const child = join(path, entry.name);
    try {
      visitCloneDirectory(child, root, state, clone, index);
    } catch (error) {
      recordError(state, error, child);
    }
  }
}

function visitCloneDirectory(path, root, state, clone, index) {
  const key = indexKey(path);
  // A tracked gitlink can have an initialized worktree or no local .git entry.
  if (index.tracked.has(key) || state.tracked.has(key)) return;
  const category = directoryCategory(path);
  // Nested repositories remain separate checkout units.
  if (category === 'clones') return;
  if (category !== 'caches') return walkCloneCaches(path, root, state, clone, index);
  // Tracked cache contents must survive while their checkout survives.
  if (!index.ancestors.has(key)) planCandidate(path, root, category, lstatSync(path), state, clone);
}

function verifyClone(path) {
  // Linked worktrees use external Git metadata and need Git's own worktree cleanup.
  if (!lstatSync(join(path, '.git')).isDirectory()) {
    throw new Error('Linked worktree or redirected Git directory');
  }
  const worktree = git(path, ['rev-parse', '--show-toplevel']).toString().replace(/\r?\n$/, '');
  // A core.worktree override must never cause salvage to read another checkout.
  if (worktree !== path) throw new Error('Git worktree differs from the scratch copy');
  for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'shallow']) {
    // A partial history or interrupted operation cannot be restored from patches alone.
    if (statIfPresent(join(path, '.git', name))) throw new Error('Incomplete Git history or operation in progress');
  }
}

function commitPatch(path) {
  const history = ['HEAD', '--all', '--reflog', '--not', '--remotes'];
  // Format-patch omits merge commits and would lose their merge resolutions or stash state.
  if (git(path, ['rev-list', '--merges', '--max-count=1', ...history]).length) {
    throw new Error('Local merge commits or stashes require manual backup');
  }
  return git(path, ['format-patch', '--stdout', '--always', '--binary', '--no-ext-diff', '--no-textconv', '--root', ...history]);
}

const DIFF_OPTIONS = ['--binary', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/'];

function section(label, patch) {
  return patch.length ? [Buffer.from('\n# ' + label + '\n'), patch] : [];
}

function salvage(path, repo, now) {
  verifyClone(path);
  const indexEntries = nulPaths(git(path, ['ls-files', '-v', '-z']));
  // Git diff can hide changes to paths marked assume-unchanged or skip-worktree.
  if (indexEntries.some((entry) => /^[a-zS] /.test(entry))) {
    throw new Error('Git index hides worktree changes. Clear assume-unchanged or skip-worktree before cleanup');
  }
  const commits = commitPatch(path);
  const worktree = git(path, ['diff', ...DIFF_OPTIONS, 'HEAD', '--']);
  const staged = git(path, ['diff', ...DIFF_OPTIONS, '--cached', 'HEAD', '--']);
  const untracked = nulPaths(git(path, ['ls-files', '--others', '--exclude-standard', '-z']));
  const parts = [commits, ...section('WORKTREE (relative to HEAD)', worktree)];
  // The index may contain a different version of a file than the worktree does.
  if (!staged.equals(worktree)) parts.push(...section('INDEX (relative to HEAD)', staged));
  appendUntracked(path, untracked, parts);
  if (!parts.some((part) => part.length)) return undefined;
  return writeSalvage(path, repo, now, parts);
}

function appendUntracked(path, names, parts) {
  let bytes = parts.reduce((total, part) => total + part.length, 0);
  for (const name of names) {
    // Git interprets a lone hyphen as stdin. Preserve such a clone for manual backup.
    if (name === '-') throw new Error('Untracked file named "-" requires manual backup');
    const patch = git(path, ['diff', '--no-index', ...DIFF_OPTIONS, '--', '/dev/null', name], [0, 1]);
    // Bound memory for clones with many untracked files. An oversized clone stays in place.
    bytes += patch.length;
    if (bytes > PATCH_LIMIT) throw new Error('Combined salvage patch exceeds 64 MiB');
    parts.push(...section('UNTRACKED', patch));
  }
}

function writeSalvage(path, repo, now, parts) {
  const backups = join(dirname(repo), 'jini-backups');
  const date = new Date(now).toISOString().slice(0, 10);
  const folder = join(backups, 'artifact-salvage-' + date);
  for (const dir of [backups, folder]) {
    // Never follow a symlink out of the required backup location.
    if (!plainDirectory(dir)) mkdirSync(dir, { mode: 0o700 });
  }
  const { file, fd } = openSalvage(folder, basename(path));
  try {
    writeFileSync(fd, Buffer.concat(parts));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return file;
}

function openSalvage(folder, name) {
  for (let attempt = 1; ; attempt++) {
    const suffix = attempt === 1 ? '' : '-' + attempt;
    const file = join(folder, name + suffix + '.patch');
    try {
      return { file, fd: openSync(file, 'wx', 0o600) };
    } catch (error) {
      // Preserve an earlier backup for a same-named clone or a previous run.
      if (error.code !== 'EEXIST') throw error;
    }
  }
}

function confirmUnchanged(item) {
  // Check again before deleting, including changes made while salvage was being written.
  if (realpathSync(item.path) !== item.path) {
    throw fail('E_OUTSIDE_SCOPE', item.path, 'Cleanup candidate resolves through a symlink');
  }
  const current = inspect(item.path, item.root, lstatSync(item.path));
  if (current.changed !== item.changed || current.newest !== item.newest || current.bytes !== item.bytes) {
    throw fail('E_CHANGED', item.path, 'Artifact changed during cleanup');
  }
}

function applyCandidate(item, state) {
  confirmUnchanged(item);
  // Write and flush the entire backup before removing any part of a clone.
  if (item.category === 'clones') {
    try {
      item.salvage = salvage(item.path, state.repo, state.now);
    } catch (error) {
      throw fail('E_SALVAGE_FAILED', item.path, error.message);
    }
    confirmUnchanged(item);
  }
  confirmUntracked(state.repo, item.path, ROOTS);
  // A retained clone's index also protects its generated directories.
  if (item.owner) confirmUntracked(item.owner, item.path, ['.']);
  rmSync(item.path, { recursive: true });
}

function confirmUntracked(repo, path, paths) {
  // The index may have changed since the initial scan.
  const { tracked, ancestors } = protectTracked(repo, paths);
  for (let entry = path; entry !== repo; entry = dirname(entry)) {
    if (tracked.has(indexKey(entry))) throw fail('E_OUTSIDE_SCOPE', path, 'A Git index tracks this path');
  }
  if (ancestors.has(indexKey(path))) throw fail('E_OUTSIDE_SCOPE', path, 'A Git index tracks contents of this directory');
}

function processCandidates(state, apply) {
  for (const item of state.candidates) {
    try {
      if (apply) applyCandidate(item, state);
      state.summary[item.category] += item.bytes;
      state.processed.push({ path: item.path, category: item.category, bytes: item.bytes, salvage: item.salvage });
    } catch (error) {
      recordError(state, error, item.path, 'E_DELETE_FAILED');
    }
  }
}

function scanRoots(state) {
  for (const name of ROOTS) {
    const path = join(state.repo, name);
    try {
      const root = scratchRoot(state.repo, name);
      // A scratch root must never itself be a second repository or a tracked gitlink.
      if (!root || state.tracked.has(indexKey(root))) continue;
      if (statIfPresent(join(root, '.git'))) throw fail('E_OUTSIDE_SCOPE', root, 'Scratch root is a Git checkout');
      scanDirectory(root, root, state);
    } catch (error) {
      recordError(state, error, path);
    }
  }
}

function showNotes(notes, json) {
  if (!notes.length) return;
  // Keep stdout parseable in JSON mode while emitting the pre-deletion list in both modes.
  const print = json ? console.error : console.log;
  print('Review these notes for the bug catalog before applying cleanup:');
  for (const path of notes) print('  ' + JSON.stringify(path));
}

function report(state, notes, apply, json) {
  if (json) {
    console.log(JSON.stringify({
      dryRun: !apply, notes, items: state.processed, bytesByCategory: state.summary, errors: state.errors,
    }));
    return;
  }
  for (const item of state.processed) {
    const backup = item.salvage ? ' (saved to ' + JSON.stringify(item.salvage) + ')' : '';
    console.log(item.category + ' ' + JSON.stringify(item.path) + backup);
  }
  for (const { code, path, message } of state.errors) console.error(code + ' ' + JSON.stringify(path) + ' ' + message);
  console.log(apply ? 'Bytes freed by category' : 'Candidate bytes by category (dry run)');
  for (const [category, bytes] of Object.entries(state.summary)) console.log('  ' + category + ' ' + bytes);
}

function options() {
  try {
    return parseArgs({
      options: { repo: { type: 'string' }, 'dry-run': { type: 'boolean' }, apply: { type: 'boolean' }, json: { type: 'boolean' } },
    }).values;
  } catch (error) {
    throw fail('E_USAGE', '.', error.message);
  }
}

function repository(path) {
  const repo = realpathSync(resolve(path));
  let top;
  try {
    top = git(repo, ['rev-parse', '--show-toplevel']).toString().replace(/\r?\n$/, '');
  } catch (error) {
    throw fail('E_OUTSIDE_SCOPE', repo, error.message);
  }
  // The Git index must belong to the supplied repo rather than an enclosing checkout.
  if (repo !== top) throw fail('E_OUTSIDE_SCOPE', repo, '--repo must be a Git worktree root');
  return repo;
}

function run(values) {
  // Require explicit intent and reject contradictory modes.
  if (!values.repo || (values.apply && values['dry-run'])) {
    throw fail('E_USAGE', values.repo ?? '.', 'Usage: node scripts/clean-local-artifacts.mjs --repo <path> [--dry-run | --apply] [--json]');
  }
  const repo = repository(values.repo);
  const state = {
    repo, now: Date.now(), ...protectTracked(repo), candidates: [], errors: [], processed: [],
    summary: { clones: 0, caches: 0, media: 0, notes: 0 },
  };
  scanRoots(state);
  const notes = state.candidates.filter(({ category }) => category === 'notes').map(({ path }) => path);
  showNotes(notes, values.json);
  processCandidates(state, values.apply);
  report(state, notes, values.apply, values.json);
  if (state.errors.length) process.exitCode = 1;
}

let values;
try {
  values = options();
  run(values);
} catch (error) {
  const state = { errors: [], processed: [], summary: { clones: 0, caches: 0, media: 0, notes: 0 } };
  recordError(state, error, values?.repo ?? '.');
  report(state, [], values?.apply, values?.json ?? process.argv.includes('--json'));
  process.exitCode = 1;
}
