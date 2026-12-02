import { expect, test } from 'vitest';
import { createAgUiResumeRegistry } from '@jini-ai/chat/server/ag-ui/resume';
import { createSurfaceExchangeStore, classifyConfirmationAnswer } from '../surface-exchanges.js';

// The tool exchange and the timed resume registry own independent expiry rights.
const handoff = { ownerKey: 'owner', threadId: 'thread', parentRunId: 'original', interruptId: 'approval', state: { cursor: 7 }, scopeKey: 'guest', expiresAtMs: 100 };

test('exchange expiry denies the tool while the retained continuation remains claimable', async () => {
  let now = 0;
  const callbacks: (() => void)[] = [];
  const exchanges = createSurfaceExchangeStore({ clock: { nowMs: () => now }, idGenerator: { newId: () => 'exchange' },
    scheduler: { schedule: ({ callback }) => { callbacks.push(callback); return () => {}; } }, defaultChannel: 'mcp-ui' }, { idleTtlMs: 10, maxLifetimeMs: 20 });
  const exchange = exchanges.open({ binding: { toolId: 'tool', principalId: 'owner' }, emit: async () => {} });
  const store = createAgUiResumeRegistry({ caps: { global: 1, perScope: 1 }, nowMs: () => now,
    schedule: () => () => {}, onAbandon: () => {} });
  store.park(handoff);
  const answer = exchange.receive({});
  now = 10;
  callbacks[1]!();
  const expired = await answer;
  expect(expired).toEqual({ status: 'expired' });
  expect(classifyConfirmationAnswer({ answer: expired })).toEqual({ confirmed: false, reason: 'expired' });
  expect(store.claim({ ownerKey: 'owner', input: { threadId: 'thread', runId: 'fresh', parentRunId: 'original',
    state: null, tools: [], messages: [], context: [], resume: [{ interruptId: 'approval', status: 'resolved', payload: 'allow' }] } })?.entry.state).toEqual({ cursor: 7 });
});
