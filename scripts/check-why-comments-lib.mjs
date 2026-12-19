/**
 * Core of the why-comment gate. Owner rule: refactors MOVE "why" comments with the code, never
 * delete them. A comment block deleted in a commit range is a violation unless its normalized
 * text survives somewhere: in the lines the range added, or in the current text of any tracked
 * file of this repo or the configured sibling repos. Every collaborator (git, file reads) is
 * injected so the unit tests need no real repository.
 */
import { tsImport } from 'tsx/esm/api';

const core = await tsImport('../packages/devops/src/host-checks/why-comments.ts', import.meta.url);
export const {
  blockId, buildCorpus, classifyBlock, commentLines, containment, deletedBlocks,
  findLostBlocks, findSurvivors, normalizeText,
} = core;

const SOURCE_FILE = /\.(ts|tsx|mjs|js)$/;

function startFile(files) {
  const file = { oldPath: undefined, ranges: [], added: [], inHunk: false };
  files.push(file);
  return file;
}

function readHunk(file, line) {
  const m = /^@@ -(\d+)(?:,(\d+))? \+/.exec(line);
  file.inHunk = true;
  if (m) file.ranges.push([Number(m[1]), Number(m[1]) + Number(m[2] ?? 1) - 1]);
}

/**
 * Parses `git diff -U0 --no-renames` into the old-file line ranges each hunk removed or rewrote
 * and the text each file gained. Headers only count before a file's first hunk, so an added line
 * that happens to start with `++ ` is content, not a header.
 * @returns {{files: {oldPath: string, ranges: number[][]}[], addedTexts: string[]}}
 */
export function parseDiff(diffText) {
  const parsed = [];
  let file;
  for (const line of diffText.split('\n')) {
    if (line.startsWith('diff --git ')) file = startFile(parsed);
    else if (file) applyDiffLine(file, line);
  }
  return {
    files: parsed.filter(f => f.oldPath && SOURCE_FILE.test(f.oldPath)).map(({ oldPath, ranges }) => ({ oldPath, ranges })),
    addedTexts: parsed.map(f => f.added.join('\n')).filter(Boolean),
  };
}

function applyDiffLine(file, line) {
  if (line.startsWith('@@')) readHunk(file, line);
  else if (!file.inHunk && line.startsWith('--- ')) file.oldPath = line === '--- /dev/null' ? undefined : line.slice(6);
  else if (file.inHunk && line.startsWith('+')) file.added.push(line.slice(1));
}

/** Allow-list: `{ version: 1, allow: [{ id, reason }] }`. A missing reason is an error, never a silent pass. */
export function parseDebt(jsonText) {
  const parsed = JSON.parse(jsonText);
  if (!parsed || !Array.isArray(parsed.allow)) throw new Error('why-comments debt file needs an "allow" array');
  for (const entry of parsed.allow) {
    if (!entry || typeof entry.id !== 'string' || typeof entry.reason !== 'string' || entry.reason.trim() === '') {
      throw new Error(`why-comments debt entry ${JSON.stringify(entry)} needs an "id" and a non-empty "reason"`);
    }
  }
  return new Map(parsed.allow.map(entry => [entry.id, entry.reason]));
}
