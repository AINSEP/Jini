import { EventType } from '@ag-ui/core';
import { MCP_UI_ACTION_PLAN_META_KEY, MCP_UI_EXPIRES_AT_META_KEY } from '@jini-ai/protocol/mcp-ui';
import { expect, it, vi } from 'vitest';
import { SURFACE_EXCHANGE_META } from '../../../surface-recovery.js';
import { createAgUiResumeRegistry, readAgUiApprovalCard } from '../../resume.js';

const first = { ownerKey: 'owner', scopeKey: 'scope-a', threadId: 'thread', parentRunId: 'parent',
  interruptId: 'interrupt', expiresAtMs: 20, state: { cursor: '9' } };
const input = { threadId: 'thread', parentRunId: 'parent', runId: 'fresh', state: null, tools: [], messages: [], context: [], forwardedProps: {},
  resume: [{ interruptId: 'interrupt', status: 'resolved', payload: 'allow' }] };

it('releases the returned timer when the scheduler expires the pause before returning', () => {
  let now = 0;
  const cancel = vi.fn();
  const onAbandon = vi.fn();
  const schedule = vi.fn<Parameters<typeof createAgUiResumeRegistry>[0]['schedule']>(({ callback }) => {
    now = 20;
    callback();
    return cancel;
  });
  const registry = createAgUiResumeRegistry({ caps: { global: 1, perScope: 1 }, nowMs: () => now, schedule, onAbandon });
  expect(registry.park(first)).toBe(true);
  expect(schedule).toHaveBeenCalledExactlyOnceWith({ delayMs: 20, callback: expect.any(Function) }, {});
  expect(onAbandon).toHaveBeenCalledExactlyOnceWith({ entry: first, reason: 'expired' }, {});
  expect(cancel).toHaveBeenCalledExactlyOnceWith();
  expect(registry.claim({ input, ownerKey: 'owner' })).toBeUndefined();
  registry.shutdown({});
  expect(onAbandon).toHaveBeenCalledTimes(1);
  expect(cancel).toHaveBeenCalledTimes(1);
});

it.each([undefined, null, {}, 'confirm,cancel'])('leaves a card with non-array actions ordinary: %j', actions => {
  expect(readAgUiApprovalCard({
    event: { type: EventType.CUSTOM, name: 'ext.mcp-ui', value: { resource: { _meta: {
      [SURFACE_EXCHANGE_META]: { exchangeId: 'exchange', toolId: 'tool' },
      [MCP_UI_ACTION_PLAN_META_KEY]: { title: 'Proceed?', actions },
    } } } }, extensionPrefix: 'ext.', fallbackMessage: 'Approve?',
  })).toBeUndefined();
});

function fixture() {
  let now = 0;
  const work: (() => void)[] = [];
  const cancels: (() => void)[] = [];
  const onAbandon = vi.fn();
  const registry = createAgUiResumeRegistry<{ cursor: string }>({
    caps: { global: 2, perScope: 1 }, nowMs: () => now, onAbandon,
    schedule: ({ callback }) => { work.push(callback); const cancel = vi.fn(); cancels.push(cancel); return cancel; },
  });
  return { registry, work, cancels, onAbandon, tick: (at: number) => { now = at; } };
}

it('invalid addresses leave the owner’s right intact', () => {
  const { registry, cancels } = fixture();
  expect(registry.park(first)).toBe(true);
  for (const bad of [null, { ...input, threadId: 'foreign' }, { ...input, parentRunId: 'wrong' },
    { ...input, runId: 'parent' }, { ...input, runId: '' }, { ...input, runId: 'x'.repeat(129) },
    { ...input, messages: false }, { ...input, resume: [] }, { ...input, resume: [...input.resume, ...input.resume] },
    { ...input, resume: [{ interruptId: 'interrupt', status: 'resolved', payload: { allow: true } }] },
    { ...input, resume: [{ interruptId: 'x'.repeat(129), status: 'cancelled' }] },
  ]) expect(registry.claim({ input: bad, ownerKey: 'owner' })).toBeUndefined();
  expect(registry.claim({ input, ownerKey: 'foreign' })).toBeUndefined();
  expect(registry.park({ ...first, scopeKey: 'scope-b', ownerKey: 'other' })).toBe(false);
  expect(registry.claim({ input: { ...input, runId: 'r'.repeat(128) }, ownerKey: 'owner' }))
    .toEqual({ entry: first, runId: 'r'.repeat(128), decision: 'allow' });
  expect(cancels[0]).toHaveBeenCalledOnce();
  expect(registry.claim({ input, ownerKey: 'owner' })).toBeUndefined();
});

it('claim, Stop and expiry have one winner', () => {
  const { registry, tick, work, onAbandon, cancels } = fixture();
  registry.park(first);
  expect(registry.claim({ input: { ...input, resume: [{ interruptId: 'interrupt', status: 'cancelled' }] }, ownerKey: 'owner' }))
    .toEqual({ entry: first, runId: 'fresh', decision: 'cancelled' });
  const stopped = { ...first, interruptId: 'stop' };
  registry.park(stopped);
  expect(registry.abandonWhere({ matches: entry => entry.ownerKey === 'owner', reason: 'stopped' })).toBe(1);
  tick(20);
  work.forEach(callback => callback());
  expect(registry.abandon({ interruptId: 'stop', reason: 'stopped' })).toBe(false);
  expect(onAbandon).toHaveBeenCalledExactlyOnceWith({ entry: stopped, reason: 'stopped' }, {});
  for (const cancel of cancels) expect(cancel).toHaveBeenCalledOnce();
});

it('cap, expiry and shutdown release the timer and payload', () => {
  const { registry, tick, work, onAbandon, cancels } = fixture();
  const second = { ...first, scopeKey: 'scope-b', ownerKey: 'second', interruptId: 'second', expiresAtMs: 30 };
  const third = { ...first, scopeKey: 'scope-c', ownerKey: 'third', interruptId: 'third', expiresAtMs: 40 };
  expect(registry.park(first)).toBe(true);
  expect(registry.park({ ...first, ownerKey: 'other', interruptId: 'same-scope' })).toBe(false);
  expect(registry.park(second)).toBe(true);
  expect(registry.park(third)).toBe(false);
  tick(20);
  expect(registry.claim({ input, ownerKey: 'owner' })).toBeUndefined();
  work[0]!();
  expect(registry.park({ ...third, expiresAtMs: Infinity })).toBe(false);
  expect(registry.park(third)).toBe(true);
  registry.shutdown({});
  registry.shutdown({});
  expect(onAbandon.mock.calls).toEqual([[{ entry: first, reason: 'expired' }, {}],
    [{ entry: second, reason: 'shutdown' }, {}], [{ entry: third, reason: 'shutdown' }, {}]]);
  for (const cancel of cancels) expect(cancel).toHaveBeenCalledOnce();
});

it('only identified confirmation cards can park', () => {
  const read = (meta: unknown, name = 'ext.mcp-ui') => readAgUiApprovalCard({
    event: { type: EventType.CUSTOM, name, value: { resource: { _meta: meta } } },
    extensionPrefix: 'ext.', fallbackMessage: 'Approve?',
  });
  const exchange = { exchangeId: 'e', toolId: 'tool' };
  const plan = { title: 'Proceed?', actions: [{ id: 'help' }, { id: 'confirm' }, { id: 'cancel' }] };
  const meta = { [SURFACE_EXCHANGE_META]: exchange, [MCP_UI_ACTION_PLAN_META_KEY]: plan, [MCP_UI_EXPIRES_AT_META_KEY]: 37 };
  expect(read(meta)).toEqual({ exchangeId: 'e', toolId: 'tool', message: 'Proceed?', expiresAtMs: 37 });
  expect(read({ ...meta, [MCP_UI_ACTION_PLAN_META_KEY]: { ...plan, title: [] }, [MCP_UI_EXPIRES_AT_META_KEY]: Infinity }))
    .toStrictEqual({ exchangeId: 'e', toolId: 'tool', message: 'Approve?' });
  expect(read(meta, 'ext.other')).toBeUndefined();
  for (const bad of [null, [], { ...meta, [SURFACE_EXCHANGE_META]: { ...exchange, toolId: '' } },
    { ...meta, [MCP_UI_ACTION_PLAN_META_KEY]: { actions: [null, { id: 'confirm' }] } }]) expect(read(bad)).toBeUndefined();
});
