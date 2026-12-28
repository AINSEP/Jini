/**
 * Large `exports` maps are slow: Node deserializes the whole map again while resolving specifiers.
 * A package with a `public-exports.json` beside its `package.json` publishes a compact map of
 * wildcard patterns, and that file is the exact list of subpaths the map must resolve.
 *
 * This module is the one owner of the relation between the two:
 *   resolveExport   Node's subpath resolution (exact key, else the most specific pattern)
 *   expandExports   compact map -> every subpath it actually resolves
 *   compressExports list -> smallest map that resolves exactly the listed subpaths
 *
 * Only trailing patterns (`./dir/*`) are generated. Their precedence is the same in Node,
 * TypeScript and the common bundler resolvers.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LIST_FILE = 'public-exports.json';

const MODULE_SOURCE = /(?<!\.d)\.(?:tsx?|jsx?)$/;
const DIST_TARGET = /^\.\/dist\/(.*?)(?:\.d\.ts|\.js)$/;

/** Every module the build emits from `src`, as `dir/name` without extension. Test files are
 * included: a local build emits them, so a pattern must not make them importable either. */
export function sourceModules(packageDir) {
  const modules = new Set();
  const visit = (directory, prefix) => {
    if (!existsSync(directory)) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      if (entry.isDirectory()) visit(join(directory, entry.name), `${prefix}${entry.name}/`);
      else if (MODULE_SOURCE.test(entry.name)) modules.add(prefix + entry.name.replace(MODULE_SOURCE, ''));
    }
  };
  visit(join(packageDir, 'src'), '');
  return modules;
}

function substitute(value, match) {
  if (typeof value === 'string') return value.replaceAll('*', () => match);
  if (Array.isArray(value)) return value.map(entry => substitute(entry, match));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, substitute(entry, match)]));
}

function patternsOf(map) {
  return Object.keys(map).filter(key => key.includes('*')).map(key => {
    const [prefix, suffix] = key.split('*');
    return { key, prefix, suffix };
  }).sort((a, b) => b.prefix.length - a.prefix.length || b.key.length - a.key.length);
}

/** The value Node selects for `subpath` (`./x`), with `*` filled in. `null` means excluded,
 * `undefined` means no key matches. Both are not importable. */
export function resolveExport(map, subpath, patterns = patternsOf(map)) {
  if (Object.hasOwn(map, subpath) && !subpath.includes('*')) return map[subpath];
  const found = patterns.find(({ key, prefix, suffix }) => subpath.length >= key.length
    && subpath.startsWith(prefix) && subpath.endsWith(suffix));
  if (!found) return undefined;
  return substitute(map[found.key], subpath.slice(found.prefix.length, subpath.length - found.suffix.length));
}

function strings(value) {
  if (typeof value === 'string') return [value];
  if (value === null || typeof value !== 'object') return [];
  return Object.values(value).flatMap(strings);
}

/** Whether every target of a pattern-derived value is a module the build emits. */
function emitted(value, modules) {
  const targets = strings(value);
  return targets.length > 0 && targets.every(target => modules.has(DIST_TARGET.exec(target)?.[1]));
}

function specifierCandidates(modules) {
  const candidates = new Set();
  for (const name of modules) {
    candidates.add(`./${name}`);
    if (name.endsWith('/index')) candidates.add(`./${name.slice(0, -'/index'.length)}`);
  }
  return candidates;
}

const byKey = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sorted = map => Object.fromEntries(Object.entries(map).sort(([a], [b]) => byKey(a, b)));

/** Every subpath the map resolves to something that exists: explicit keys as written, plus each
 * source module a pattern reaches. Patterns that the list itself declares are kept as patterns. */
export function expandExports({ map, list = {}, modules }) {
  const patterns = patternsOf(map);
  const expanded = {};
  for (const [key, value] of Object.entries(map)) {
    if (value === null) continue;
    if (!key.includes('*') || Object.hasOwn(list, key)) expanded[key] = value;
  }
  const declared = Object.fromEntries(Object.entries(list).filter(([key]) => key.includes('*')));
  const declaredPatterns = patternsOf(declared);
  for (const subpath of new Set([...specifierCandidates(modules), ...Object.keys(list)])) {
    if (subpath.includes('*') || Object.hasOwn(map, subpath)) continue;
    const value = resolveExport(map, subpath, patterns);
    if (!value || !emitted(value, modules)) continue;
    // A pattern the list declares already stands for what it reaches.
    if (!Object.hasOwn(list, subpath)
      && JSON.stringify(resolveExport(declared, subpath, declaredPatterns)) === JSON.stringify(value)) continue;
    expanded[subpath] = value;
  }
  return sorted(expanded);
}

/** The `*` template of a value whose targets are all `dist/<name>.*` (or `dist/<name>/index.*`). */
function templateOf(key, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const name = key.slice(2);
  const template = {};
  for (const [condition, target] of Object.entries(value)) {
    const match = typeof target === 'string' && DIST_TARGET.exec(target);
    if (!match || match[1] !== name) return undefined;
    template[condition] = `./dist/*${target.slice('./dist/'.length + name.length)}`;
  }
  return JSON.stringify(template);
}

function commonTemplate(list) {
  const counts = new Map();
  for (const [key, value] of Object.entries(list)) {
    const template = templateOf(key, value);
    if (template) counts.set(template, (counts.get(template) ?? 0) + 1);
  }
  const best = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  return best && JSON.parse(best);
}

function directoryTree(specifiers) {
  const node = () => ({ children: new Map(), specifiers: [] });
  const root = node();
  for (const subpath of specifiers) {
    let at = root;
    for (const part of subpath.slice(2).split('/').slice(0, -1)) {
      if (!at.children.has(part)) at.children.set(part, node());
      at = at.children.get(part);
    }
    at.specifiers.push(subpath);
  }
  return root;
}

/**
 * The smallest map resolving exactly `list`: each directory either inherits its parent's pattern
 * or adds `./dir/*` (to `dist/dir/*`, to `dist/dir/*\/index`, or to `null`), and every subpath the
 * chosen pattern would get wrong becomes an exact key. Solved exactly by dynamic programming.
 * @complexity O(S) pattern choices per directory, so linear in subpaths times four contexts.
 */
export function compressExports({ list, modules }) {
  const fixed = Object.fromEntries(Object.entries(list).filter(([key]) => key.includes('*')));
  const regular = commonTemplate(list);
  const shapes = { none: null };
  if (regular) {
    shapes.file = regular;
    shapes.index = Object.fromEntries(Object.entries(regular)
      .map(([condition, target]) => [condition, target.replace('*', '*/index')]));
  }
  const fixedPatterns = patternsOf(fixed);
  const wanted = new Map(Object.entries(list).filter(([key]) => !key.includes('*')));
  const candidates = new Set([...specifierCandidates(modules), ...wanted.keys()]);
  // A subpath the list's own patterns expose stays exposed.
  for (const subpath of candidates) {
    const value = wanted.has(subpath) ? undefined : resolveExport(fixed, subpath, fixedPatterns);
    if (value && emitted(value, modules)) wanted.set(subpath, value);
  }

  /** What `subpath` gets from the inherited context, or undefined when it is not importable. */
  const inherited = (context, subpath) => {
    if (context === 'fixed') return resolveExport(fixed, subpath, fixedPatterns);
    if (context === 'none') return undefined;
    const value = substitute(shapes[context], subpath.slice(2));
    return emitted(value, modules) ? value : undefined;
  };
  const agrees = (context, subpath) => {
    const value = wanted.get(subpath);
    const got = inherited(context, subpath);
    if (value !== undefined) return JSON.stringify(got) === JSON.stringify(value);
    return !got || !emitted(got, modules);
  };

  const memo = new Map();
  const solve = (node, prefix, context) => {
    const id = `${context} ${prefix}`;
    if (memo.has(id)) return memo.get(id);
    const forced = Object.hasOwn(fixed, `./${prefix}*`);
    // A `null` pattern is pointless where nothing is importable yet.
    const choices = forced ? [null] : [null, ...Object.keys(shapes).filter(shape => !(shape === 'none' && context === 'none'))];
    let best;
    for (const choice of choices) {
      const active = forced ? 'fixed' : choice ?? context;
      let cost = choice ? 1 : 0;
      for (const subpath of node.specifiers) if (!agrees(active, subpath)) cost += 1;
      for (const [name, child] of node.children) cost += solve(child, `${prefix}${name}/`, active).cost;
      if (!best || cost < best.cost) best = { cost, choice, active };
    }
    memo.set(id, best);
    return best;
  };

  const map = { ...fixed };
  const emit = (node, prefix, context) => {
    const { choice, active } = solve(node, prefix, context);
    if (choice) map[`./${prefix}*`] = substitute(shapes[choice], `${prefix}*`);
    for (const subpath of node.specifiers) if (!agrees(active, subpath)) map[subpath] = wanted.get(subpath) ?? null;
    for (const [name, child] of node.children) emit(child, `${prefix}${name}/`, active);
  };
  const root = directoryTree([...candidates].filter(subpath => subpath !== '.'));
  emit(root, '', 'none');
  if (wanted.has('.')) map['.'] = wanted.get('.');
  return sorted(map);
}

/** A map this much larger than its generated form has grown explicit keys back. */
export function exportMapOversize({ map, list, modules }) {
  const generated = Object.keys(compressExports({ list, modules })).length;
  const actual = Object.keys(map).length;
  return actual > generated * 1.2 + 10 ? { actual, generated } : undefined;
}

/** Whether a map without a list is large and repetitive enough that it must be generated. */
export function shouldCompress({ map, modules }) {
  const keys = Object.keys(map);
  if (keys.length < 60 || !keys.every(key => key.startsWith('.'))) return false;
  const list = Object.fromEntries(Object.entries(map).filter(([, value]) => value !== null));
  return Object.keys(compressExports({ list, modules })).length <= keys.length * 0.6;
}

/** Differences between a package's list and what its map resolves. Empty when they agree. */
export function exportListProblems({ map, list, modules }) {
  const actual = expandExports({ map, list, modules });
  const problems = [];
  for (const [subpath, value] of Object.entries(list)) {
    if (!Object.hasOwn(actual, subpath)) problems.push(`listed subpath "${subpath}" no longer resolves`);
    else if (JSON.stringify(actual[subpath]) !== JSON.stringify(value)) problems.push(`"${subpath}" resolves to different targets than listed`);
  }
  for (const subpath of Object.keys(actual)) {
    if (!Object.hasOwn(list, subpath)) problems.push(`"${subpath}" is importable but not listed`);
  }
  return problems;
}

export function readExportList(packageDir) {
  const file = join(packageDir, LIST_FILE);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
}

/**
 * The manifest with `exports` written out subpath by subpath, for checks that enumerate it.
 * Values come from the real map, never from the list. Unchanged for packages without a list.
 * `from` is the package directory, or a `file:` URL of its `package.json`.
 */
export function expandManifest(manifest, from) {
  const packageDir = from instanceof URL ? fileURLToPath(new URL('.', from)) : from;
  const list = readExportList(packageDir);
  if (!list) return manifest;
  return { ...manifest, exports: expandExports({ map: manifest.exports, list, modules: sourceModules(packageDir) }) };
}
