import { expect, it } from 'vitest';
import { splitScreenFences, streamScreenFences } from '../screen-fences.js';

it('resumes at every chunk boundary using only a checkpoint and tail', () => {
  const text = 'before\n```screen sample@1\r\nabc\r\n```\r\n```screen sample@2\nx\n```';
  for (let i = 0; i <= text.length; i++) {
    const first = streamScreenFences({ chunk: text.slice(0, i) });
    const tail = streamScreenFences({ checkpoint: structuredClone(first.checkpoint), chunk: text.slice(i), done: true });
    const events = [...first.events, ...tail.events];
    expect(events.filter(e => e.kind === 'open').map(e => e.slot)).toEqual([0, 1]);
    expect(events.filter(e => e.kind === 'close').map(e => e.slot)).toEqual([0, 1]);
    const sources = events.filter(e => e.kind === 'source');
    expect(sources.map(e => e.source).join('')).toBe('abc\r\nx\n');
    for (const e of sources) expect(text.slice(e.offset, e.offset + e.source.length)).toBe(e.source);
  }
  expect(splitScreenFences({ text })).toMatchObject([{ text: 'before\n' }, { version: '1', closed: true }, { version: '2', closed: true }]);
});

it('preserves repeated pieces and leaves code examples literal', () => {
  const text = '````md\n```screen sample@1\nfoo\n```\n````';
  expect(splitScreenFences({ text })).toEqual([{ kind: 'text', text }]);
  const { events } = streamScreenFences({ chunk: '```screen sample@1\nx\nx\n' });
  expect(events.filter(e => e.kind === 'source').map(e => e.source)).toEqual(['x\n', 'x\n']);
});
