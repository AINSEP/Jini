import { describe, expect, it } from 'vitest';
import { dropBrokenStart, keepTextEnd, keepTextStart } from '../redaction-cut.js';
import { fromChildExit, fromThrown } from '../failure-record.js';

describe('cuts that leave no broken word', () => {
  it('returns text within the limit unchanged', () => {
    expect(keepTextStart({ text: ' one two ', max: 9 })).toBe(' one two ');
    expect(keepTextEnd({ text: ' one two ', max: 9 })).toBe(' one two ');
  });

  it('drops the word the limit broke and keeps a word the limit did not break', () => {
    expect(keepTextStart({ text: 'one two three', max: 6 })).toBe('one');
    expect(keepTextStart({ text: 'one two three', max: 7 })).toBe('one two');
    expect(keepTextEnd({ text: 'one two three', max: 7 })).toBe('three');
    expect(keepTextEnd({ text: 'one two three', max: 9 })).toBe('two three');
  });

  it('leaves a note when nothing but a broken word would remain', () => {
    expect(keepTextStart({ text: 'x'.repeat(20), max: 10 })).toBe('[cut]');
    expect(keepTextEnd({ text: 'x'.repeat(20), max: 10 })).toBe('[cut]');
    expect(dropBrokenStart({ text: 'xxxx' })).toBe('[cut]');
  });

  it('keeps no part of a value that either failure limit cuts through', () => {
    const value = 'Zq9'.repeat(20);
    const start = fromThrown({ error: `${'word '.repeat(403)}${value}` });
    const end = fromChildExit({ stderrTail: `${value}${' word'.repeat(403)}` });
    expect(start.vendorMessage).not.toContain('Zq9');
    expect(end.stderrTail).not.toContain('Zq9');
  });
});
