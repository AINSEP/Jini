import { it, expect, vi } from 'vitest';
import type { ToolExecutionContext } from '@jini-ai/core';
import type { SurfaceCardSecretSpec } from '@jini-ai/core/contracts/cards';
import { createApiKeyTools } from '../api-keys.js';

it('exposes metadata, routes mutations and keeps submitted values in the card save callback', async () => {
  const value = 'fake-private-123456789xyz';
  const outputs: unknown[] = [];
  const row = { id: 'one', providerId: 'p', label: 'Example', savedAt: null, uses: [], availableUses: [], value };
  const port = { list: async () => [row], add: vi.fn(), replace: vi.fn(), switchUse: vi.fn(),
    check: vi.fn().mockResolvedValue(true), remove: vi.fn().mockResolvedValue(false) };
  const defineSecretCardTool = (spec: SurfaceCardSecretSpec<unknown, unknown, unknown>) => ({
    handler: () => async (ctx: ToolExecutionContext) => {
      const prep = await spec.prepare({ ctx });
      outputs.push(spec.form({ prep }));
      const saved = await spec.save({ values: { key: value }, prep, signal: ctx.signal });
      const run = { status: 'saved' as const, saved };
      outputs.push(spec.outcome({ prep, run }));
      return spec.result({ prep, run });
    },
  });
  const tools = createApiKeyTools({
    toolId: 'api_keys', metadata: { api_keys: { capability: 'write', consent: 'not-required' } },
    categories: ['general'], catalogModule: 'test', authorize: async () => port, cards: { defineSecretCardTool },
    form: () => ({ title: 'Key', description: '', submitLabel: 'Save', app: {} }),
  } as never);
  const handler = tools.registrations[0]!.handler;
  const call = (input: unknown) => handler({ input, signal: new AbortController().signal } as ToolExecutionContext, {});
  for (const input of [{ action: 'list' }, { action: 'add', providerId: 'p' }, { action: 'replace', id: 'one' },
    { action: 'check', id: 'one' }, { action: 'switchUse', id: 'one', use: 'chat', enabled: false },
    { action: 'remove', id: 'one' }]) outputs.push(await call(input));
  await expect(call({ action: 'add', providerId: 'p', value })).rejects.toThrow();
  expect(port.add).toHaveBeenCalledExactlyOnceWith({ providerId: 'p', value });
  expect(port.replace).toHaveBeenCalledWith({ id: 'one', value });
  expect(port.switchUse).toHaveBeenCalledWith({ id: 'one', use: 'chat', enabled: false });
  expect(port.remove).toHaveBeenCalledWith({ id: 'one' });
  expect(JSON.stringify(outputs)).toContain('Example');
  expect(JSON.stringify(outputs)).not.toMatch(/fake-private|9xyz/);
});

it('can request a local copy by id and cannot set the removal scope', async () => {
  const share = vi.fn();
  const remove = vi.fn();
  const tools = createApiKeyTools({
    toolId: 'api_keys', metadata: { api_keys: { capability: 'write', consent: 'not-required' } },
    catalogModule: 'test', authorize: async () => ({ share, remove }),
  } as never);
  const call = (input: unknown) => tools.registrations[0]!.handler({ input } as ToolExecutionContext, {});
  expect(await call({ action: 'share', id: 'local' })).toEqual({ saved: true });
  expect(share).toHaveBeenCalledExactlyOnceWith({ id: 'local' });
  await expect(call({ action: 'remove', id: 'shared', scope: 'everywhere' })).rejects.toThrow();
  expect(remove).not.toHaveBeenCalled();
});
