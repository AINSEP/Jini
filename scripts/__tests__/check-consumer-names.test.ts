import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkConsumerNames, findNameLines, hashName } from '../check-consumer-names.mjs';

// Invented names: one word, two words and four words once written out.
const names = {
  hashes: new Set(['quorvia', 'bluefernhq', 'makeitsonow'].map(hashName)),
  lengths: new Set([7, 10, 11]),
};

describe('findNameLines', () => {
  it.each([
    ['capitalized', 'Quorvia'],
    ['upper case', 'QUORVIA'],
    ['camel-case identifier', 'quorviaAuthMode'],
    ['upper-case identifier', 'QUORVIA_DATA_DIR'],
    ['hyphenated with a suffix', 'quorvia-66'],
    ['before another script', 'Quorvia를'],
    ['mixed case', 'qUorViA'],
    ['spaced', 'Bluefern HQ'],
    ['pair hyphenated', 'bluefern-hq'],
    ['pair joined', 'bluefernhq'],
    ['pair in camel case', 'BluefernHq'],
    ['pair wrapped in a comment', 'the Bluefern\n * HQ host'],
    ['four words spaced', 'Make It So Now'],
    ['four words hyphenated', 'make-it-so-now'],
    ['four words joined', 'MakeItSoNow'],
  ])('finds a %s name', (_label, text) => {
    expect(findNameLines(text, names)).toHaveLength(1);
  });

  it('reports the line of each occurrence', () => {
    expect(findNameLines('a\nQuorvia and Quorvia\nb\nBluefern HQ', names)).toEqual([2, 2, 4]);
  });

  it.each([
    ['a longer word holding a name', 'aquorvial'],
    ['a longer word with non-ASCII letters', 'kaquorviağı'],
    ['words split by punctuation', 'bluefern, hq'],
    ['only part of a name', 'bluefern'],
  ])('ignores %s', (_label, text) => {
    expect(findNameLines(text, names)).toEqual([]);
  });

  it('ignores ordinary words that only look like a listed name', () => {
    expect(findNameLines('kazanacağı dostarczana pokazana consumption Zanabazar')).toEqual([]);
  });
});

describe('checkConsumerNames', () => {
  let root: string;
  const write = (file: string, content: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
    execFileSync('git', ['add', file], { cwd: root });
  };
  const check = (allowed: Record<string, number> = {}) => checkConsumerNames({ root, names, allowed });

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'consumer-names-'));
    execFileSync('git', ['init', '-q'], { cwd: root });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('gives the file and line', () => {
    write('docs/a.md', 'one\nused by Quorvia\n');
    expect(check()).toEqual(['docs/a.md:2: consumer app name']);
  });

  it('checks file names', () => {
    write('docs/quorvia-notes.md', 'nothing\n');
    expect(check()).toEqual(['docs/quorvia-notes.md: the file name holds a consumer app name']);
  });

  it('allows exactly the counted uses in a listed file', () => {
    write('a.json', '{ "quorvia": {} }\n');
    expect(check({ 'a.json': 1 })).toEqual([]);
    write('a.json', '{ "quorvia": {} }\n// Quorvia\n');
    expect(check({ 'a.json': 1 })).toHaveLength(2);
    write('a.json', '{}\n');
    expect(check({ 'a.json': 1 })).toEqual([expect.stringContaining('lower its allowed count')]);
  });

  it('leaves the vendored toolkit and untracked files alone', () => {
    write('AI-Dev-Shop/a.md', 'Quorvia\n');
    writeFileSync(path.join(root, 'untracked.md'), 'Quorvia\n');
    expect(check()).toEqual([]);
  });
});

it('the repository names no consumer app', () => {
  expect(checkConsumerNames({ root: path.resolve(import.meta.dirname, '../..') })).toEqual([]);
}, 300_000);
