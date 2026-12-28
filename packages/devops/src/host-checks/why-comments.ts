/**
 * Core of the why-comment gate. Owner rule: refactors MOVE "why" comments with the code, never
 * delete them. A comment block deleted in a commit range is a violation unless its normalized
 * text survives somewhere: in the lines the range added, or in the current text of any tracked
 * file of this repo or the configured sibling repos. Every collaborator (git, file reads) is
 * injected so the unit tests need no real repository.
 */
import { createHash } from 'node:crypto';
import { extractComments } from './why-comments-lexer.js';
import { parseUniqueJson, type Finding } from './profile.js';

const SOURCE_FILE = /\.(ts|tsx|mjs|js)$/;
const DIRECTIVE_LINE = /^(eslint(-[a-z]+)*\b|@ts-(ignore|expect-error|nocheck|check)\b|istanbul\s|c8\s|v8\s|prettier-ignore\b|@?vitest-environment\b|@jest-environment\b|biome-ignore\b|#(end)?region\b|\/\s*<reference\b|#?\s?sourceMappingURL=|@preserve\b|@vite-ignore\b|webpack[A-Z]\w*:|jscpd:|knip:)/i;
const LICENSE_TEXT = /\b(copyright|spdx-license-identifier|licensed under|all rights reserved|permission is hereby granted)\b/i;
const CODE_LINE = [
  /^(const|let|var)\s+[\w${[]+\s*(=|:|;)/,
  /^import\s.+\sfrom\s|^import\s*['"{]/,
  /^export\s+(const|let|function|async|default|class|type|interface|enum|\{|\*)/,
  /^(if|for|while|switch|catch)\s*\(/,
  /^return\b.*;$|^return\s*[([{<]/,
  /^(await|throw new)\s/,
  /^[})\]]+[;,)]*$/,
  /^[\w$.[\]]+\(.*\)[;,]?$/,
  /[;{]$|=>\s*\{?$|^\}\)?;$/,
];
const MIN_WORDS = 4;
const PREFIX_KEY = 12;
const SHINGLE_WORDS = 3;
// A comment edited in place keeps most of its words; one that lost a sentence does not.
const EDIT_CONTAINMENT = 0.75;

/** Strips comment markers per line and returns the readable lines of a raw comment block. */
export function commentLines(raw: string) {
  return raw
    .split('\n')
    .map(line => line.replace(/^\s*(\/\*+|\*+\/|\/\/+|\*+(?!\/))/, '').replace(/\*+\/\s*$/, '').trim());
}

/** Lowercase, marker-free, whitespace-collapsed text: rewrapping or re-indenting a comment never changes it. */
export function normalizeText(text: string) {
  return text
    .replace(/^[ \t]*\*+(?!\/)/gm, ' ')
    .replace(/\/\*+|\*+\/|\/\/+/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function blockId(normalized: string) {
  return createHash('sha1').update(normalized).digest('hex').slice(0, 12);
}

function looksLikeCode(lines: string[]) {
  const filled = lines.filter(Boolean);
  if (filled.length === 0) return false;
  const code = filled.filter(line => CODE_LINE.some(pattern => pattern.test(line))).length;
  return code / filled.length >= 0.5;
}

function wordCount(normalized: string) {
  return normalized.split(' ').filter(token => /[a-z0-9]/.test(token)).length;
}

/**
 * Returns the block's identity, or the reason it is exempt from the rule.
 * @returns {{skip: string} | {normalized: string, id: string}}
 */
export function classifyBlock(raw: string) {
  const lines = commentLines(raw);
  const kept = lines.filter(line => !DIRECTIVE_LINE.test(line));
  if (kept.join(' ').trim() === '') return { skip: 'directive' };
  if (LICENSE_TEXT.test(kept.join(' '))) return { skip: 'license' };
  const normalized = normalizeText(kept.join('\n'));
  if (wordCount(normalized) < MIN_WORDS) return { skip: 'label' };
  if (looksLikeCode(kept)) return { skip: 'commented-out code' };
  return { normalized, id: blockId(normalized) };
}

export type RemovedFile = { oldPath: string; oldSource: string; ranges: readonly (readonly [number, number])[] };
export type CorpusText = { path: string; text: string; own?: boolean };
type Identity = { normalized: string; id: string };
type Block = Identity & { file: string; startLine: number; endLine: number };
/** One deleted comment block that nothing kept. */
export type LostCommentBlock = Block;

type DiffFile = { oldPath: string | undefined; ranges: [number, number][]; added: string[]; inHunk: boolean };

function applyDiffLine(file: DiffFile, line: string): void {
  if (line.startsWith('@@')) {
    file.inHunk = true;
    const match = /^@@ -(\d+)(?:,(\d+))? \+/.exec(line);
    if (match) file.ranges.push([Number(match[1]), Number(match[1]) + Number(match[2] ?? 1) - 1]);
    // Headers only count before a file's first hunk, so an added line that starts with `++ ` is content.
  } else if (!file.inHunk && line.startsWith('--- ')) file.oldPath = line === '--- /dev/null' ? undefined : line.slice(6);
  else if (file.inHunk && line.startsWith('+')) file.added.push(line.slice(1));
}

/** Parses `git diff -U0 --no-renames` into the old-file line ranges each hunk removed or rewrote and
 * the text each file gained: the inputs of `findLostBlocks`, once each `oldSource` is read.
 * @complexity O(n) over the diff text. */
export function parseWhyCommentsDiff({ diffText }: { diffText: string }, _optional: Record<string, never> = {}): {
  files: Omit<RemovedFile, 'oldSource'>[]; addedTexts: string[];
} {
  const parsed: DiffFile[] = [];
  let file: DiffFile | undefined;
  for (const line of diffText.split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = { oldPath: undefined, ranges: [], added: [], inHunk: false };
      parsed.push(file);
    } else if (file) applyDiffLine(file, line);
  }
  return {
    files: parsed.flatMap(({ oldPath, ranges }) => oldPath && SOURCE_FILE.test(oldPath) ? [{ oldPath, ranges }] : []),
    addedTexts: parsed.map(entry => entry.added.join('\n')).filter(Boolean),
  };
}

function touched(block: Pick<Block, 'startLine' | 'endLine'>, ranges: RemovedFile['ranges']) {
  return ranges.some(([from, to]) => block.endLine >= from && block.startLine <= to);
}

/** Candidate deleted blocks of one old file: blocks overlapping a removed or rewritten line. */
export function deletedBlocks({ oldPath, oldSource, ranges }: RemovedFile): Block[] {
  const out = [];
  for (const block of extractComments(oldSource)) {
    if (!touched(block, ranges)) continue;
    const identity = classifyBlock(block.text);
    if (!('skip' in identity)) out.push({ file: oldPath, startLine: block.startLine, endLine: block.endLine, ...identity });
  }
  return out;
}

/** Index of what still exists: every current comment block (exact) plus per-text prefix buckets (fragment). */
export function buildCorpus(texts: readonly CorpusText[]) {
  const blocks = new Set<string>();
  const flat = [];
  for (const { path, text } of texts) {
    if (SOURCE_FILE.test(path)) {
      for (const block of extractComments(text)) {
        const identity = classifyBlock(block.text);
        if (!('skip' in identity)) blocks.add(identity.normalized);
      }
    }
    flat.push(normalizeText(text));
  }
  return { blocks, flat };
}

function prefixIndex(pending: ReadonlySet<string>) {
  const index = new Map<string, string[]>();
  for (const text of pending) {
    const key = text.slice(0, PREFIX_KEY);
    if (!index.has(key)) index.set(key, []);
    index.get(key)!.push(text);
  }
  return index;
}

function survivorsIn(haystack: string, index: ReadonlyMap<string, string[]>, survivors: Set<string>) {
  for (let pos = 0; pos <= haystack.length - PREFIX_KEY; pos += 1) {
    if (pos > 0 && haystack[pos - 1] !== ' ') continue;
    const candidates = index.get(haystack.slice(pos, pos + PREFIX_KEY));
    for (const text of candidates ?? []) if (haystack.startsWith(text, pos)) survivors.add(text);
  }
}

/** One pass over the corpus: returns the set of pending texts that occur as a substring somewhere. */
export function findSurvivors(pending: ReadonlySet<string>, flat: readonly string[]) {
  const survivors = new Set<string>();
  const index = prefixIndex(pending);
  for (const haystack of flat) survivorsIn(haystack, index, survivors);
  return survivors;
}

function shingles(normalized: string) {
  const words = normalized.split(' ').filter(token => /[a-z0-9]/.test(token));
  const out = [];
  for (let i = 0; i + SHINGLE_WORDS <= words.length; i += 1) out.push(words.slice(i, i + SHINGLE_WORDS).join(' '));
  return out;
}

/** Fraction of the block's 3-word runs that a pool still contains: an edit keeps most, a deletion keeps none. */
export function containment(normalized: string, pool: ReadonlySet<string>) {
  const runs = shingles(normalized);
  if (runs.length === 0) return 0;
  return runs.filter(run => pool.has(run)).length / runs.length;
}

function shinglePool(texts: readonly string[]) {
  return new Set(texts.flatMap(text => shingles(normalizeText(text))));
}

/**
 * @param {{oldPath: string, oldSource: string, ranges: number[][]}[]} files
 * @param {string[]} addedTexts  text of lines the range added
 * @param {{path: string, text: string, own?: boolean}[]} currentTexts  current text of every file in all configured repos;
 *   `own` marks this repo's files, whose same-path text also decides whether a comment was edited in place
 */
export function findLostBlocks({ files, addedTexts, currentTexts }: {
  files: readonly RemovedFile[]; addedTexts: readonly string[]; currentTexts: readonly CorpusText[];
}): Block[] {
  const candidates = files.flatMap(f => deletedBlocks(f));
  const corpus = buildCorpus([...currentTexts, ...addedTexts.map((text, i) => ({ path: `added-${i}`, text }))]);
  const unmatched = candidates.filter(c => !corpus.blocks.has(c.normalized));
  const survivors = findSurvivors(new Set(unmatched.map(c => c.normalized)), corpus.flat);
  const edited = editedInPlace({ addedTexts, currentTexts });
  return unmatched.filter(c => !survivors.has(c.normalized) && !edited(c));
}

/** Predicate: did the block's wording mostly survive in the range's added text or in its own file's current text? */
function editedInPlace({ addedTexts, currentTexts }: { addedTexts: readonly string[]; currentTexts: readonly CorpusText[] }) {
  const added = shinglePool(addedTexts);
  const own = new Map(currentTexts.filter(entry => entry.own).map(entry => [entry.path, entry.text]));
  const ownPools = new Map<string, Set<string>>();
  const ownPool = (file: string) => {
    if (!ownPools.has(file)) ownPools.set(file, shinglePool([own.get(file)!]));
    return ownPools.get(file)!;
  };
  return (c: Block) => containment(c.normalized, added) >= EDIT_CONTAINMENT
    || (own.has(c.file) && containment(c.normalized, ownPool(c.file)) >= EDIT_CONTAINMENT);
}

/** The version and required reason are part of the checked-in baseline format. */
export function parseWhyCommentsDebt(json: string): Map<string, string> {
  const parsed = parseUniqueJson(json) as { version?: unknown; allow?: unknown } | null;
  if (!parsed || parsed.version !== 1 || Object.keys(parsed).length !== 2 || !Array.isArray(parsed.allow)) {
    throw new TypeError('Malformed why-comments baseline');
  }
  const allowances = new Map<string, string>();
  for (const entry of parsed.allow) {
    const { id, reason } = parseAllowance(entry);
    // Each normalized comment has a single allowance, even if it appeared in multiple files.
    if (allowances.has(id)) throw new TypeError('Duplicate why-comments debt ID');
    allowances.set(id, reason);
  }
  return allowances;
}

function parseAllowance(value: unknown): { id: string; reason: string } {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 2) {
    throw new TypeError('Malformed why-comments allowance');
  }
  const { id, reason } = value as Record<string, unknown>;
  if (typeof id !== 'string' || !/^[0-9a-f]{12}$/.test(id) || typeof reason !== 'string' || !reason.trim()) {
    throw new TypeError('Malformed why-comments allowance');
  }
  return { id, reason };
}

export function compareWhyComments(
  base: ReadonlyMap<string, string>,
  head: ReadonlyMap<string, string>,
  debtPath: string,
  lost: readonly Block[],
): Finding[] {
  const findings: Finding[] = [];
  for (const id of head.keys()) {
    if (!base.has(id)) findings.push({ check: 'why-comments', path: debtPath, line: 1, id, reason: 'debt-growth' });
  }
  for (const { file, startLine, id } of lost) {
    if (!head.has(id)) findings.push({ check: 'why-comments', path: file, line: startLine, id, reason: 'removed' });
  }
  return findings;
}
