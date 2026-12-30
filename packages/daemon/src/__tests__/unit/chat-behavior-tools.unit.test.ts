import { describe, expect, it, vi } from 'vitest';
import { createChatBehaviorRegistrations } from '../../chat-settings.js';

function setup() {
  const values = { stopOnClose: false, alwaysOn: false, compactHistory: true, subagents: false };
  const get = vi.fn(async () => ({ ...values }));
  const set = vi.fn(async (request: { setting: keyof typeof values; enabled: boolean }) => {
    values[request.setting] = request.enabled;
    return { ...values };
  });
  const tools = createChatBehaviorRegistrations({
    get, set, authorize: ({ principal }) => principal.id === 'owner' ? 'allow' : 'deny',
  });
  const read = tools.find(({ descriptor }) => descriptor.id === 'chat_behavior_get')!;
  const write = tools.find(({ descriptor }) => descriptor.id === 'chat_behavior_set')!;
  const ctx = { executionId: 'call', principal: { id: 'owner' }, run: { id: 'run' },
    signal: new AbortController().signal, input: {} } as Parameters<typeof read.handler>[0];
  return { read, write, ctx, get, set, values };
}

describe('chat behavior settings tools', () => {
  it('reads and updates all four settings through the host, including the existing subagents value', async () => {
    const { read, write, ctx, get, set, values } = setup();
    expect(await read.handler(ctx)).toEqual(values);
    expect(get).toHaveBeenCalledWith({ principal: ctx.principal, run: ctx.run, signal: ctx.signal });
    for (const setting of ['stopOnClose', 'alwaysOn', 'compactHistory', 'subagents'] as const) {
      const enabled = !values[setting];
      expect(await write.handler({ ...ctx, input: { setting, enabled } })).toEqual(values);
      expect(set).toHaveBeenLastCalledWith({ principal: ctx.principal, run: ctx.run, signal: ctx.signal, setting, enabled });
      expect(values[setting]).toBe(enabled);
    }
    expect(await read.handler(ctx)).toEqual({ stopOnClose: true, alwaysOn: true, compactHistory: false, subagents: true });
  });

  it('requires write confirmation and binds authorization to the calling principal and run', async () => {
    const { read, write, ctx } = setup();
    expect(read.descriptor.readOnly).toBe(true);
    expect(write.descriptor.requiresConfirmation).toBe(true);
    const input = { setting: 'subagents', enabled: true };
    expect(await write.policy.authorize({ ...ctx, input, tool: write.descriptor })).toBe('allow');
    expect(await write.policy.authorize({ ...ctx, input, principal: { ...ctx.principal, id: 'other' }, tool: write.descriptor })).toBe('deny');
  });

  it('rejects malformed inputs and scope selectors before reading or saving', async () => {
    const { read, write, ctx, get, set } = setup();
    await expect(read.handler({ ...ctx, input: { runId: 'other' } })).rejects.toThrow('takes no arguments');
    for (const input of [{ setting: 'subagents', enabled: 'true' }, { setting: 'permissions', enabled: true },
      { setting: 'alwaysOn', enabled: true, principalId: 'other' }]) {
      await expect(write.handler({ ...ctx, input })).rejects.toThrow('behavior setting');
    }
    expect(get).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });
});
