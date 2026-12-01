import { describe, expect, it } from 'vitest';
import { stripArtifact } from '../index.js';

const HTML_DOC = '<!doctype html><html><head></head><body><h1>Hello there, world</h1></body></html>';

describe('artifacts/strip', () => {
  it('removes a real artifact block and trims the surrounding whitespace', () => {
    const content = `before\n<artifact identifier="a" type="text/html" title="T">${HTML_DOC}</artifact>\nafter`;
    const stripped = stripArtifact({ content: content });
    expect(stripped).not.toContain('<artifact');
    expect(stripped).toBe('before\n\nafter');
  });

  it('leaves a literal "<artifact>" recited in a fenced code block untouched', () => {
    const content = ['explaining the protocol:', '```', '<artifact identifier="a" type="text/html" title="t">body</artifact>', '```'].join('\n');
    expect(stripArtifact({ content: content })).toBe(content);
  });

  it('refuses to strip a malformed block with a real open tag but no real close tag (fail-closed)', () => {
    const content = `text <artifact identifier="a" type="text/html" title="t">unterminated body`;
    expect(stripArtifact({ content: content })).toBe(content);
  });

  it('finds the real close tag past a literal "</artifact>" recited inside inline code', () => {
    const content = 'text <artifact identifier="a" type="text/html" title="t">See `</artifact>` written literally, then the real end.</artifact> trailing';
    const stripped = stripArtifact({ content: content });
    expect(stripped).toBe('text  trailing');
  });

  it('refuses to strip when the open tag itself never terminates with ">"', () => {
    const content = 'text <artifact identifier="a"';
    expect(stripArtifact({ content: content })).toBe(content);
  });

  it('parses single-quoted attribute values in the open tag, not just double-quoted', () => {
    const content = `text <artifact identifier='a' type='text/html' title='t'>${HTML_DOC}</artifact> trailing`;
    expect(stripArtifact({ content: content })).toBe('text  trailing');
  });

  it(
    'terminates promptly on many false-positive close-tag matches inside skip ranges, instead of hanging (regression test for findUnskipped/findRealOpen\'s for(;;) loops)',
    () => {
      // 500 literal "</artifact>" occurrences, each wrapped in backticks so
      // computeSkipRanges treats them as inline code (a skip range) — forces
      // findUnskipped to advance past all 500 false matches before it reaches
      // the real close tag. A low explicit timeout means a future change that
      // broke the indexOf-based termination this file relies on (see the
      // comments on findUnskipped/findRealOpen) fails this test fast and by
      // name, instead of only surfacing as a mysteriously slow/hung test run.
      const decoys = Array.from({ length: 500 }, () => '`</artifact>`').join(' ');
      const content = `text <artifact identifier="a" type="text/html" title="t">${decoys} real body</artifact> trailing`;
      expect(stripArtifact({ content: content })).toBe('text  trailing');
    },
    1000,
  );

  it('leaves content unchanged when an unterminated open tag follows a stray earlier close tag', () => {
    const content = 'stray </artifact> then <artifact identifier="a"';
    expect(stripArtifact({ content })).toBe(content);
  });
});
