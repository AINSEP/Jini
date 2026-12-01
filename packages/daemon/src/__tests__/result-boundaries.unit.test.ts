import { describe, expect, it } from 'vitest';
import { createToolResultDiagnosticProjection, projectDiagnosticFrame } from '../tool-result-diagnostics.js';

describe('diagnostic framing boundaries', () => {
  it.each([0, -1, NaN, Infinity, 1.5])('rejects an invalid frame bound %j', maxFrameChars => {
    expect(() => createToolResultDiagnosticProjection({}, { maxFrameChars }))
      .toThrow('diagnostic frame limit must be a positive integer');
  });

  it('bounds standalone frames and flushes a dropped tail only once', () => {
    expect(projectDiagnosticFrame({ line: 'oversized' }, { maxFrameChars: 8 }))
      .toBe('[diagnostic frame exceeded image projection limit]');
    const projection = createToolResultDiagnosticProjection({}, { maxFrameChars: 8 });
    expect(projection.feed({ chunk: '12345678' })).toBe('');
    expect(projection.feed({ chunk: '9more' })).toBe('');
    expect(projection.flush({})).toBe('[diagnostic frame exceeded image projection limit]');
    expect(projection.flush({})).toBe('');
    expect(projection.feed({ chunk: '\n12345678\n' })).toBe('\n12345678\n');
  });

  it.each([null, 'url', {}, { type: 'url', data: 'unchanged', media_type: 'image/png' },
    { type: 'base64', data: 3, media_type: 'image/png' }, { type: 'base64', data: 'unchanged' },
  ])('preserves unrecognized image sources rather than inventing a summary: %j', source => {
    const frame = { content: [{ type: 'image', source }] };
    expect(JSON.parse(projectDiagnosticFrame({ line: JSON.stringify(frame) }))).toEqual(frame);
  });
});
