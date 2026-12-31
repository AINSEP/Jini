import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { codexLiveFrames } from '../defs/codex/live-stream.js';
import { createJsonEventStreamHandler } from '../json-event-stream.js';

it('emits one metadata receipt per completed picture across exec and live frames', () => {
  const events: unknown[] = [];
  const parser = createJsonEventStreamHandler({ kind: 'codex', onEvent: event => events.push(event) });
  const send = (frame: unknown) => parser.feed({ chunk: JSON.stringify(frame) + '\n' });
  const item = { type: 'image_generation', id: 'first', result: 'YWJj', status: 'completed', url: 'https://example.invalid' };
  for (const type of ['item.started', 'item.updated', 'item.completed', 'item.completed']) send({ type, item });
  const live = codexLiveFrames('item/completed', { item: { ...item, type: 'imageGeneration', id: 'second' } }, undefined, new Set());
  live.forEach(send);
  send({ type: 'item.completed', item: { ...item, id: 'third', result: item.url, status: 'failed' } });
  parser.flush();
  expect(events).toEqual(['first', 'second'].map(id => ({
    type: 'generated_image', id, origin: 'codex', status: 'completed',
    contentId: 'sha256:' + createHash('sha256').update('abc').digest('hex'),
  })));
  expect(JSON.stringify(live)).not.toMatch(/YWJj|https/);
});
