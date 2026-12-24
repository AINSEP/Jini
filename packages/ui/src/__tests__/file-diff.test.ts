import { expect, it } from 'vitest';
import { fileDiff } from '../file-diff.js';

it('aligns replacements, insertions and shared anchors with their original line numbers', () => {
  const result = fileDiff('start\r\nold\nanchor\nend', 'start\r\nnew\nanchor\nextra\nend');
  expect(result).toEqual({
    bounded: false, added: 2, removed: 1,
    rows: [
      { left: { line: 1, text: 'start\r\n' }, right: { line: 1, text: 'start\r\n' }, changed: false },
      { left: { line: 2, text: 'old\n' }, right: { line: 2, text: 'new\n' }, changed: true },
      { left: { line: 3, text: 'anchor\n' }, right: { line: 3, text: 'anchor\n' }, changed: false },
      { left: undefined, right: { line: 4, text: 'extra\n' }, changed: true },
      { left: { line: 4, text: 'end' }, right: { line: 5, text: 'end' }, changed: false },
    ],
  });
});

it('preserves blank lines and handles a missing file on either side', () => {
  const line = { line: 1, text: '\n' };
  expect(fileDiff(null, '\n')).toEqual({
    bounded: false, added: 1, removed: 0, rows: [{ left: undefined, right: line, changed: true }],
  });
  expect(fileDiff('\n', null)).toEqual({
    bounded: false, added: 0, removed: 1, rows: [{ left: line, right: undefined, changed: true }],
  });
  expect(fileDiff(null, '')).toEqual({ bounded: false, added: 0, removed: 0, rows: [] });
});

it('aligns large shared regions without allocating a full-file matrix', () => {
  const shared = 'same\n'.repeat(3_000);
  const result = fileDiff(shared + 'old', shared + 'new');
  expect(result).toMatchObject({ bounded: false, added: 1, removed: 1 });
  expect(result.rows).toHaveLength(3_001);
  expect(result.rows.at(-1)?.right).toEqual({ line: 3_001, text: 'new' });
});

it.each([
  ['character count', 'a'.repeat(256_001), ''],
  ['line count', 'a\n'.repeat(5_001), ''],
  ['alignment cells', 'a\n'.repeat(1_024), 'b\n'.repeat(1_024)],
])('falls back when the %s exceeds the budget', (_limit, before, after) => {
  expect(fileDiff(before, after)).toEqual({ bounded: true, rows: [], added: undefined, removed: undefined });
});

it('folds distant context and emits all removals before additions in an edit', () => {
  const result = fileDiff('a\nb\nc\nold1\nold2\nd\ne\nf', 'a\nb\nc\nnew1\nnew2\nd\ne\nf', {
    contextLines: 1, layout: 'unified',
  });
  expect(result).toMatchObject({ bounded: false, added: 2, removed: 2 });
  expect(result.rows.map(row => 'kind' in row ? row : row.left?.text ?? row.right?.text)).toEqual([
    { kind: 'fold', length: 2, leftStart: 1, rightStart: 1 },
    'c\n', 'old1\n', 'old2\n', 'new1\n', 'new2\n', 'd\n',
    { kind: 'fold', length: 2, leftStart: 7, rightStart: 7 },
  ]);
});

const rowTexts = (rows: ReturnType<typeof fileDiff>['rows'] | readonly unknown[]) =>
  (rows as { kind?: string; left?: { text: string }; right?: { text: string } }[]).map(row =>
    row.kind ? row : [row.left?.text ?? null, row.right?.text ?? null]);

it('keeps both edges of an unchanged file and folds what lies between them', () => {
  const text = 'a\nb\nc\nd\ne\n';
  const folded = fileDiff(text, text, { contextLines: 1 });
  expect(folded).toMatchObject({ bounded: false, added: 0, removed: 0 });
  expect(rowTexts(folded.rows)).toEqual([
    ['a\n', 'a\n'], { kind: 'fold', length: 3, leftStart: 2, rightStart: 2 }, ['e\n', 'e\n'],
  ]);
  // Too short to hide anything: every line stays.
  expect(rowTexts(fileDiff('a\nb\n', 'a\nb\n', { contextLines: 1 }).rows)).toEqual([['a\n', 'a\n'], ['b\n', 'b\n']]);
});

it('keeps context on both sides of the gap between two edits, numbering the fold on each side', () => {
  const result = fileDiff('old\nb\nc\nd\ne\nold', 'new\nextra\nb\nc\nd\ne\nnew', { contextLines: 1 });
  const texts = rowTexts(result.rows);
  const fold = texts.findIndex(row => !Array.isArray(row));
  expect(texts.slice(fold - 1, fold + 2)).toEqual([
    ['b\n', 'b\n'], { kind: 'fold', length: 2, leftStart: 3, rightStart: 4 }, ['e\n', 'e\n'],
  ]);
  expect(result).toMatchObject({ added: 3, removed: 2 });
});
