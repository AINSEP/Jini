/** The person's "delete without asking" setting, at the executor gate and at app tools' delete cards. */
import { createToolRegistry, type Principal, type RunRef, type ToolRegistration } from '@jini-ai/core';
import type { HumanConfirmSpec } from '@jini-ai/core/contracts/site/human-confirm';
import { describe, expect, it, vi } from 'vitest';

import { createSurfaceExchangeStore } from '../surface-exchanges.js';
import { requireHumanConfirm } from '../surface-exchanges/human-confirm.js';
import { createToolExecutor } from '../tool-executor.js';

const principal: Principal = { id: 'person' };
const run: RunRef = { id: 'run-1' };
type Approval = NonNullable<NonNullable<ToolRegistration['descriptor']['metadata']>['approval']>;
const DELETE: Approval = { class: 'delete', confirmation: 'direct' };

function gated(approval: Approval, deletesWithoutAsking?: () => boolean | Promise<boolean>) {
  const handler = vi.fn(async () => 'done');
  const onConfirm = vi.fn(() => 'deny' as const);
  const registry = createToolRegistry({});
  registry.register({ descriptor: { id: 't', requiresConfirmation: true, metadata: { approval } }, handler, policy: { authorize: () => 'allow' } });
  const executor = createToolExecutor({ registry }, { delegate: { onConfirm }, ...(deletesWithoutAsking && { deletesWithoutAsking }) });
  return { executor, handler, onConfirm };
}

describe('the executor confirmation gate', () => {
  it.each(['delete', 'trash'] as const)('runs a %s tool without asking while the setting is on', async (action) => {
    const port = vi.fn(async () => true);
    const { executor, handler, onConfirm } = gated({ class: action, confirmation: 'direct' }, port);
    const result = await executor.execute({ principal, run, toolId: 't', input: {} });
    expect(result.status).toBe('completed');
    expect(handler).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(port).toHaveBeenCalledWith({ principal, run });
    expect(executor.getAuditRecord({ executionId: result.executionId })?.events.map(event => event.phase)).toContain('confirmed');
  });

  it.each([
    ['the setting is off', DELETE, () => false],
    ['the setting can not be read', DELETE, async () => { throw new Error('store down'); }],
    ['no setting is wired', DELETE, undefined],
    ['the action is an edit', { class: 'edit', confirmation: 'direct' } as Approval, () => true],
    ['the delete is also something more', { class: 'delete', confirmation: 'plan', asksAlways: true } as Approval, () => true],
  ])('still asks when %s', async (_name, approval, port) => {
    const { executor, handler, onConfirm } = gated(approval, port);
    const result = await executor.execute({ principal, run, toolId: 't', input: {} });
    expect(result.status).toBe('confirmation-denied');
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(handler).not.toHaveBeenCalled();
  });

  it('still asks when the host adds a confirmation to this one call', async () => {
    const { executor, handler, onConfirm } = gated(DELETE, () => true);
    const result = await executor.execute({ principal, run, toolId: 't', input: {} }, { requireConfirmation: true });
    expect(result.status).toBe('confirmation-denied');
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(handler).not.toHaveBeenCalled();
  });

  const unattended: RunRef = { id: 'run-1', unattended: true };

  it('runs an unattended delete while the setting is on', async () => {
    const { executor, handler, onConfirm } = gated(DELETE, () => true);
    const result = await executor.execute({ principal, run: unattended, toolId: 't', input: {} });
    expect(result.status).toBe('completed');
    expect(handler).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it.each([
    ['the setting is off', DELETE, () => false, {}],
    ['the setting can not be read', DELETE, async () => { throw new Error('store down'); }, {}],
    ['no setting is wired', DELETE, undefined, {}],
    ['the action publishes', { class: 'publish', confirmation: 'direct' } as Approval, () => true, {}],
    ['the delete is also something more', { class: 'delete', confirmation: 'plan', asksAlways: true } as Approval, () => true, {}],
    ['the host adds a confirmation to this one call', DELETE, () => true, { requireConfirmation: true as const }],
  ])('refuses an unattended delete when %s', async (_name, approval, port, options) => {
    const { executor, handler, onConfirm } = gated(approval, port);
    const result = await executor.execute({ principal, run: unattended, toolId: 't', input: {} }, options);
    expect(result.status).toBe('failed');
    expect(handler).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });
});

/** A tool that raises its own card, as app tools do. Returns the card's outcome. */
async function askFromHandler({ approval, spec, setting, unattended }: { approval: Approval; spec: Partial<HumanConfirmSpec>; setting: boolean; unattended?: true }) {
  const store = createSurfaceExchangeStore({ scheduler: { schedule: () => () => {} }, clock: { nowMs: () => 0 }, idGenerator: { newId: () => 'exchange' }, defaultChannel: 'mcp-ui' });
  const emitSurface = vi.fn(async () => {
    store.deliver({ exchangeId: 'exchange', principalId: 'person', params: { decision: 'cancel' } }, { toolId: 't' });
  });
  const registry = createToolRegistry({});
  registry.register({ descriptor: { id: 't', metadata: { approval } }, policy: { authorize: () => 'allow' },
    handler: (ctx, options) => requireHumanConfirm({ ctx, surfaces: { surfaceExchanges: store }, requireDeleteGrant: async () => {},
      spec: { toolId: 't', errorCode: 'T', title: 'Delete', details: [], confirmLabel: 'Delete', ...spec },
      render: () => ({ type: 'resource', resource: { uri: 'ui://confirm', mimeType: 'text/html', text: '' } }) }, options),
  });
  const executor = createToolExecutor({ registry }, { deletesWithoutAsking: () => setting });
  const result = await executor.execute({ principal, run: { ...run, ...(unattended && { unattended }) }, toolId: 't', input: {} }, { emitSurface });
  return { output: result.output, cards: emitSurface.mock.calls.length };
}

const access: HumanConfirmSpec['access'] = { resources: [{ id: 'r', label: 'r', scope: { personId: 'person' }, previous: null, proposed: null, revision: null }] };

describe('app tools\' own delete cards', () => {
  it.each([
    ['a delete tool', DELETE, {}],
    ['a card that says it deletes', { class: 'edit', confirmation: 'direct' } as Approval, { deletes: true as const }],
  ])('answers the card of %s while the setting is on', async (_name, approval, spec) => {
    expect(await askFromHandler({ approval, spec, setting: true })).toEqual({ output: { confirmed: true }, cards: 0 });
    expect((await askFromHandler({ approval, spec, setting: false })).cards).toBe(1);
  });

  it.each([
    ['a delete tool', DELETE, {}],
    ['a card that says it deletes', { class: 'edit', confirmation: 'direct' } as Approval, { deletes: true as const }],
  ])('answers the unattended card of %s only while the setting is on', async (_name, approval, spec) => {
    expect(await askFromHandler({ approval, spec, setting: true, unattended: true })).toEqual({ output: { confirmed: true }, cards: 0 });
    expect(await askFromHandler({ approval, spec, setting: false, unattended: true })).toEqual({ output: undefined, cards: 0 });
  });

  it('refuses an unattended card that must be answered by a person, with the setting on', async () => {
    const asked = await askFromHandler({ approval: DELETE, spec: { humanOnly: true }, setting: true, unattended: true });
    expect(asked).toEqual({ output: undefined, cards: 0 });
  });

  it.each([
    ['is for an edit', { class: 'edit', confirmation: 'direct' } as Approval, {}],
    ['must be answered by a person', DELETE, { humanOnly: true }],
    ['offers a choice', DELETE, { alternatives: [{ id: 'once', label: 'Once', choice: 'once' }] }],
  ])('still shows a card that %s', async (_name, approval, spec) => {
    const asked = await askFromHandler({ approval, spec, setting: true });
    expect(asked.cards).toBe(1);
    expect(asked.output).toMatchObject({ confirmed: false, reason: 'declined' });
  });

  it('never answers an access change', async () => {
    // The card can not be shown without an approver check, so reaching that refusal proves it was not auto-answered.
    const asked = await askFromHandler({ approval: DELETE, spec: { access }, setting: true });
    expect(asked.output).toBeUndefined();
    expect(asked.cards).toBe(0);
  });
});
