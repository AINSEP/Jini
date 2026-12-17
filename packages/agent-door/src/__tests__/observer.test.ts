import { expect, it } from 'vitest';
import { createSession } from '../session.js';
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

it('deduplicates within a checkpoint and remembers its cursor for live replay', async () => {
  const run = createRunObserver();
  const token = { kind: 'text', text: 'a', cursor: 0 } as const;
  const nextToken = { ...token, cursor: 1 };
  run.projection([token, token, nextToken]);
  run.event(token);
  expect((await run.read()).text).toBe('aa');
  await expect(run.read({ waitMs: Infinity })).rejects.toThrow('Invalid wait');
  await expect(run.read({ cursor: 0.5 })).rejects.toThrow('Invalid run cursor');
});

it('replays early updates and restores a disconnected turn from its replacement source', async () => {
  const session = createSession(async () => { throw new Error('unexpected dispatch'); });
  const source = () => ({ signal: new AbortController().signal, async stop() {}, async fetchStatus() { return null; } });
  const receipts: string[] = [];
  const begin = () => session.begin(source(), receipt => receipts.push(receipt.conversationId), () => 'fallback');
  const first = begin();
  first({ kind: 'event', event: { kind: 'text', text: 'a' } });
  first({ kind: 'accepted', runId: 'r' });
  first({ kind: 'state', status: 'disconnected' });
  const next = begin();
  next({ kind: 'accepted', runId: 'r' });
  first({ kind: 'state', status: 'failed' });
  next({ kind: 'projection', events: [], content: 'ab' });
  expect(receipts).toEqual(['fallback', 'fallback']);
  expect(await session.chat.read({ runId: 'r' })).toMatchObject({ text: 'ab', status: 'running',
    events: [{ text: 'a' }, { status: 'disconnected' }, { status: 'running' }, { text: 'b' }] });
});

it('counts repeated activities once per occurrence across live events and checkpoints', async () => {
  const run = createRunObserver();
  const activity = { kind: 'ext', name: 'mcp-ui', data: {} } as const;
  run.event(activity);
  run.projection([activity, activity]);
  run.projection([activity, activity]);
  expect((await run.read()).events).toEqual([{ kind: 'activity', type: 'ext' }, { kind: 'activity', type: 'ext' }]);
});
