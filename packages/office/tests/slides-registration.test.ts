import { randomUUID } from 'node:crypto';
import { createToolRegistry, type ToolExecutionContext, type ToolRegistration } from '@jini-ai/core';
import { expect, it, vi } from 'vitest';
import { createMemoryDeckPersistence } from '../src/slides/memory.js';
import { createDeckStore } from '../src/slides/store.js';
import { registerDeckCommands, registerSlidesTools } from '../src/slides/tools.js';

function fixture() {
  const store = createDeckStore({
    storage: createMemoryDeckPersistence(), workspaceId: 'team', changed: vi.fn(), newId: randomUUID,
    sanitizer: { sanitizeSlide: (content) => content, sanitizeStyle: (style) => style },
  });
  const registry = createToolRegistry({});
  const register = vi.fn((entry: ToolRegistration) => registry.register(entry));
  const ports = {
    store, assets: { chart: vi.fn(), image: vi.fn() }, documents: vi.fn(), renderer: { capture: vi.fn(), render: vi.fn() },
    exportFile: vi.fn(), navigate: vi.fn(), setWorkspace: vi.fn(), markups: { get: vi.fn(), save: vi.fn() },
  };
  const hostTools = new Map<string, boolean | undefined>();
  registerDeckCommands({ ...ports, registry: { register: tool => hostTools.set(tool.id, tool.uiOnly) } });
  const registerAgentTools = () => registerSlidesTools({
    ...ports, registry: { ...registry, register }, policy: { authorize: () => 'allow' }, caller: () => ({ actor: 'agent' }),
  });
  return { store, registry, register, hostTools, registerAgentTools };
}

it('registers whole-deck deletion for confirmation and checks the revision at execution', async () => {
  const { store, register, hostTools, registerAgentTools } = fixture();
  expect(hostTools.has('deck.delete')).toBe(true);
  registerAgentTools();
  const deck = store.create({ title: 'Original' });
  const deletion = register.mock.calls.find(([entry]) => entry.descriptor.id === 'deck.delete')?.[0];
  expect(deletion?.descriptor).toMatchObject({
    readOnly: false, requiresConfirmation: true, metadata: { approval: { class: 'delete', confirmation: 'plan' } },
  });
  const context: ToolExecutionContext = {
    executionId: 'delete', run: { id: 'run' }, principal: { id: 'user' }, signal: new AbortController().signal,
    input: { id: deck.id, revision: deck.revision },
  };
  const newer = store.edit({ type: 'rename', id: deck.id, revision: deck.revision, title: 'New title' });
  await expect(deletion!.handler(context)).rejects.toMatchObject({ code: 'stale-delete-revision' });
  expect(store.get({ id: deck.id })).toEqual(newer);
  await expect(deletion!.handler({ ...context, input: { id: deck.id, revision: newer.revision } }))
    .resolves.toEqual({ id: deck.id, deleted: true });
  expect(store.list()).toEqual([]);
});

it('preserves the native image command’s frontend scope in the registry', () => {
  const { registry, hostTools, registerAgentTools } = fixture();
  expect(hostTools.get('deck.image')).toBe(true);
  registerAgentTools();
  expect(registry.list({}).find(({ id }) => id === 'deck.image')?.metadata?.callerScope)
    .toBe('authenticated-frontend');
});
