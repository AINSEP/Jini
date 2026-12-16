import { expect, it } from 'vitest';
import { createRunObserver } from '../run-observer.js';
import { createDoorChannel } from '../channel.js';

it('replays from an exclusive cursor and keeps independent readers', async () => {
  const run = createRunObserver();
  run.event({ kind: 'text', text: 'first' });
  const first = await run.read();
  run.event({ kind: 'text', text: ' second' });
  expect(await run.read({ cursor: first.cursor })).toMatchObject({
    events: [{ kind: 'text', text: ' second' }], text: 'first second', cursor: 2,
  });
  expect((await run.read()).events).toHaveLength(2);
  await expect(run.read({ cursor: 3 })).rejects.toThrow('cursor');
});

it('deduplicates stable IDs and coalesced checkpoints without eating repeated tokens', async () => {
  const run = createRunObserver();
  const word = { kind: 'text', text: 'ha' } as const;
  run.event(word, 'a');
  run.event(word, 'a');
  run.event(word, 'b');
  run.projection([{ kind: 'text', text: 'haha!' }]);
  run.projection([word, word]);
  run.event({ kind: 'ext', name: 'mcp-ui', data: { token: 'redemption' } });
  const read = await run.read();
  expect(read.text).toBe('haha!');
  expect(read.events).toHaveLength(4);
  expect(JSON.stringify(read)).not.toContain('redemption');
});

it('waits through silence for a delayed terminal and preserves the first result', async () => {
  const run = createRunObserver();
  expect(await run.read({ waitMs: 1 })).toMatchObject({ done: false, status: 'running' });
  const reader = run.read({ waitMs: 5000 });
  run.state('failed');
  run.state('succeeded');
  expect(await reader).toMatchObject({ done: true, status: 'failed', cursor: 1 });
  expect((await run.read({ cursor: 1, waitMs: 5000 })).events).toEqual([]);
});

it('wakes on disconnect without settlement and on interruption without losing the turn', async () => {
  const run = createRunObserver();
  const reader = run.read({ waitMs: 5000 });
  run.state('disconnected');
  expect(await reader).toMatchObject({ status: 'disconnected', done: false });
  const waiting = run.read({ cursor: 1, waitMs: 5000 });
  run.state('interrupted');
  expect(await waiting).toMatchObject({ pending: true, done: false });
  expect(await run.read({ cursor: 2, waitMs: 5000 })).toMatchObject({ pending: true, events: [] });
  run.state('running');
  const last = run.read({ cursor: 3, waitMs: 5000 });
  run.close();
  expect(await last).toMatchObject({ status: 'disconnected', done: false });
});

it('correlates concurrent renderer calls out of order and releases readers on teardown', async () => {
  const channel = createDoorChannel();
  const read = channel.call({ kind: 'call', id: '1', tool: 'chat.read', input: { runId: 'r' } });
  expect(await channel.binding({ kind: 'next' })).toMatchObject({ tool: 'chat.read', id: '1' });
  const next = channel.binding({ kind: 'next' });
  const stop = channel.call({ kind: 'call', id: '2', tool: 'chat.stop', input: { runId: 'r' } });
  expect(await next).toMatchObject({ tool: 'chat.stop', id: '2' });
  await expect(channel.binding({ kind: 'result', id: '1', tool: 'chat.stop', output: { status: 'running' } }))
    .rejects.toThrow('Unmatched');
  await channel.binding({ kind: 'result', id: '2', tool: 'chat.stop', output: { status: 'canceled' } });
  expect(await stop).toMatchObject({ id: '2', output: { status: 'canceled' } });
  const idle = channel.binding({ kind: 'next' });
  channel.close();
  expect(await read).toMatchObject({ id: '1', kind: 'error' });
  expect(await idle).toEqual({ kind: 'closed' });
});
