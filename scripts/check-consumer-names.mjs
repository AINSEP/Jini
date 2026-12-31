#!/usr/bin/env node
/**
 * Keeps the names of consumer apps out of this public repository. Scans every tracked file and file
 * name, and fails with file and line when one appears. Use a neutral word ("a host app", "one
 * consumer") instead.
 *
 * The names are stored as SHA-256 hashes of their normalized form (lower case, separators removed).
 * A hash only keeps them out of plain text: it is not a secret, and short names are easy to guess.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const hashName = word => createHash('sha256').update(word).digest('hex');

export const NAME_HASHES = new Set([
  '40f7ae17cb244ea6f5feca530d3446c745d7e9d31d8befc11099040bf397fed1',
  'df16fc8e2c95d8ce94372ec9ca750dc8395b6537c172ed0bd09e8971e2323ae0',
  'b424d38b4fa6f5859cc56da1c1270eb996f7015c6d6fda9132f171b542ab3ad0',
  '5f0c5108e5a5f563d3c435d981ea99804a96f1ce0841d083d519e421bde3893c',
  'bc3bf42d40ef8db213acfb501af1fd40160f5fb049a0e716b37547f07ed9ee83',
  '12adfe2208a2d0650a3629d81e9d7b08da322a4ce7aeb3ce98b2f466713e42d4',
  'ddf3e0c389127210a730a517209500f1919ae830434d38902d79374388f5de9f',
]);

/**
 * Real values that code or a host reads, by exact file and count, so a new use still fails.
 * Renaming one needs a compatible migration, not an edit here.
 */
export const ALLOWED = {
  '.github/workflows/ci.yml': 1,
  'packages/agent-plugins/higgsfield-media/plugin.json': 1,
  'packages/provider-plugins/src/ai-trace-langfuse/jini.plugin.json': 1,
  'packages/provider-plugins/src/analytics-posthog/jini.plugin.json': 1,
  'packages/provider-plugins/src/observability-opentelemetry/jini.plugin.json': 1,
  'packages/provider-plugins/src/observability-sentry/jini.plugin.json': 1,
  'packages/provider-plugins/src/payments-stripe/jini.plugin.json': 1,
  'packages/provider-plugins/src/xai/jini.plugin.json': 1,
  'scripts/__tests__/integration/infra-retirement.integration.test.ts': 1,
  'scripts/check-why-comments.mjs': 1,
  'scripts/lib/publish-hygiene-self-test.ts': 3,
  'scripts/lib/source-neutrality.ts': 1,
  'scripts/sync-agentic-plugins.sh': 2,
};

// Lengths of the normalized names. Only joins of these lengths are hashed, or a run takes minutes.
export const NAME_LENGTHS = new Set([4, 5, 9, 13]);
// The longest name is written as four words.
const MAX_WORDS = 4;
const NAMES = { hashes: NAME_HASHES, lengths: NAME_LENGTHS };
// Latin only, so a particle or suffix in another script does not hide a name, and letters such as
// the Turkish ones do not split an ordinary word into something that looks like a name.
const TOKEN = /[\p{Script=Latin}\p{M}\p{Nd}]+/gu;
const PART = /\p{Lu}+(?!\p{Ll})|\p{Lu}?\p{Ll}+|\p{Nd}+|[^\p{Lu}\p{Ll}\p{Nd}]+/gu;
// What may sit between the words of one name, including a wrapped comment or list line.
const JOINER = /^[\s_\-.*/#>]{0,8}$/;

// Distinct tokens are few next to their occurrences, so each is split once.
const partCache = new Map();

/** The token as one word, or cut at camel-case and digit boundaries. */
function partsOf(token) {
  let parts = partCache.get(token);
  if (!parts) {
    parts = { whole: [token.toLowerCase()], split: (token.match(PART) ?? []).map(part => part.toLowerCase()) };
    partCache.set(token, parts);
  }
  return parts;
}

/** Words of a text with where each starts and ends, so gaps are only read for a likely name. */
function words(text, mode) {
  const found = { word: [], start: [], end: [] };
  for (const token of text.matchAll(TOKEN)) {
    let start = token.index;
    for (const part of partsOf(token[0])[mode]) {
      found.word.push(part);
      found.start.push(start);
      start += part.length;
      found.end.push(start);
    }
  }
  return found;
}

const adjacent = (text, list, i) => JOINER.test(text.slice(list.end[i], list.start[i + 1]));

// The same short joins recur throughout the tree.
const hashCache = new Map();

function cachedHash(joined) {
  let hash = hashCache.get(joined);
  if (!hash) hashCache.set(joined, hash = hashName(joined));
  return hash;
}

function nameEndingAt(text, list, last, { hashes, lengths, longest }) {
  let joined = '';
  for (let first = last; first >= 0 && last - first < MAX_WORDS; first -= 1) {
    if (first < last && !adjacent(text, list, first)) return undefined;
    joined = list.word[first] + joined;
    if (joined.length > longest) return undefined;
    if (lengths.has(joined.length) && hashes.has(cachedHash(joined))) return first;
  }
  return undefined;
}

/** Start offsets of the last word of every name found in one reading of the text. */
function nameOffsets(text, mode, names) {
  const list = words(text, mode);
  const bounded = { ...names, longest: Math.max(...names.lengths) };
  const offsets = [];
  for (let last = 0, floor = 0; last < list.word.length; last += 1) {
    const first = nameEndingAt(text, list, last, bounded);
    if (first === undefined || first < floor) continue;
    floor = last + 1;
    offsets.push(list.start[last]);
  }
  return offsets;
}

function lineCounts(text, offsets) {
  const counts = new Map();
  let line = 1;
  let newline = text.indexOf('\n');
  for (const offset of offsets) {
    for (; newline >= 0 && newline < offset; newline = text.indexOf('\n', newline + 1)) line += 1;
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  return counts;
}

/** Line numbers holding a name, one entry per occurrence. Camel-case and whole words both count. */
export function findNameLines(text, names = NAMES) {
  const passes = ['split', 'whole'].map(mode => lineCounts(text, nameOffsets(text, mode, names)));
  const numbers = new Set(passes.flatMap(counts => [...counts.keys()]));
  return [...numbers].sort((a, b) => a - b)
    .flatMap(line => Array(Math.max(...passes.map(counts => counts.get(line) ?? 0))).fill(line));
}

function readText(file) {
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return '';
  const text = readFileSync(file, 'utf8');
  return text.slice(0, 8000).includes('\0') ? '' : text;
}

function fileFailures(root, name, names, allowed) {
  const inName = findNameLines(name, names).map(() => `${name}: the file name holds a consumer app name`);
  const lines = findNameLines(readText(path.join(root, name)), names);
  if (lines.length === (allowed[name] ?? 0)) return inName;
  const note = allowed[name] ? ` (expected ${allowed[name]} allowed, found ${lines.length})` : '';
  const inText = lines.length
    ? lines.map(line => `${name}:${line}: consumer app name${note}`)
    : [`${name}: lower its allowed count in scripts/check-consumer-names.mjs${note}`];
  return [...inName, ...inText];
}

// A copied toolkit, kept as its source publishes it.
const VENDORED = /^AI-Dev-Shop\//;

export function checkConsumerNames({ root, names = NAMES, allowed = ALLOWED }) {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 })
    .split('\0').filter(name => name && !VENDORED.test(name));
  return files.flatMap(name => fileFailures(root, name, names, allowed));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const failures = checkConsumerNames({ root });
  if (failures.length) {
    console.error(`${failures.join('\n')}\n\nUse a neutral word instead, such as "a host app" or "one consumer".`);
    process.exitCode = 1;
  }
}
