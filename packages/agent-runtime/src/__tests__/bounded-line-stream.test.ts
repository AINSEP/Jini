import { expect, it } from 'vitest';
import { createBoundedLineStream } from '../core/bounded-line-stream.js';

it('counts UTF-8 across chunks and recovers at the next line after line overflow', () => {
  const lines: string[] = [];
  const errors: string[] = [];
  const stream = createBoundedLineStream({
    onLine: line => lines.push(line), onOverflow: error => errors.push(error.message),
  }, { maxLineBytes: 4 });
  stream.feed({ chunk: '\uD83D' });
  stream.feed({ chunk: '\uDE00\nééé\nok' });
  stream.flush();
  expect(lines).toEqual(['😀', 'ok']);
  expect(errors).toEqual(['Agent output exceeds the 4-byte line limit.']);
});

it('counts delimiters and dropped content towards the cumulative cap and reports it once', () => {
  const lines: string[] = [];
  const errors: string[] = [];
  const stream = createBoundedLineStream({
    onLine: line => lines.push(line), onOverflow: error => errors.push(error.message),
  }, { maxLineBytes: 3, maxTotalBytes: 9 });
  stream.feed({ chunk: 'ok\néé\n' });
  stream.feed({ chunk: 'a' });
  stream.feed({ chunk: 'b\nc\n' });
  stream.flush();
  expect(lines).toEqual(['ok']);
  expect(errors).toEqual([
    'Agent output exceeds the 3-byte line limit.',
    'Agent output exceeds the 9-byte stream limit.',
  ]);
});
