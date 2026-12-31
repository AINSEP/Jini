import { describe, expect, it } from 'vitest';
import { withoutKey } from '../redaction.js';

describe('withoutKey', () => {
  it('takes every copy of the typed key out of the text, ignoring spaces typed around it', () => {
    expect(withoutKey({ message: 'typed-key was rejected (typed-key)', apiKey: ' typed-key ' })).toBe(
      '[key hidden] was rejected ([key hidden])',
    );
  });

  it('leaves the text alone when nothing was typed', () => {
    expect(withoutKey({ message: 'Unauthorized', apiKey: '   ' })).toBe('Unauthorized');
  });
});
