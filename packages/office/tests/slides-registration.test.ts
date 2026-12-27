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
  return { store, ports, registry, register, hostTools, registerAgentTools };
}

it('leaves out whole-deck deletion when the host turns it off', () => {
  const { ports, registry, register } = fixture();
  registerSlidesTools({
    ...ports, deckDelete: false, registry: { ...registry, register },
    policy: { authorize: () => 'allow' }, caller: () => ({ actor: 'agent' }),
  });
  const ids = register.mock.calls.map(([entry]) => entry.descriptor.id);
  expect(ids).toContain('deck.create');
  expect(ids).not.toContain('deck.delete');
});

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
  expect(deletion!.summarizeApproval?.({ input: context.input })).toEqual({
    summary: 'Permanently delete “Original” and its edit history.',
    facts: [{ label: 'Deck title', value: 'Original' }, { label: 'Deck ID', value: deck.id },
      { label: 'Revision', value: String(deck.revision) }],
  });
  const newer = store.edit({ type: 'rename', id: deck.id, revision: deck.revision, title: 'New title' });
  expect(deletion!.summarizeApproval?.({ input: context.input })).toMatchObject({
    summary: 'The selected deck revision has changed.',
  });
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

const libraryId = (n: number): `LIB:${string}` => `LIB:00000000-0000-4000-8000-00000000000${n}`;

function agentRunner(register: ReturnType<typeof fixture>['register']) {
  return (id: string, input: unknown) => register.mock.calls.find(([entry]) => entry.descriptor.id === id)![0].handler({
    executionId: id, run: { id: 'run' }, principal: { id: 'user' }, signal: new AbortController().signal, input,
  });
}

it('refuses a Library reference the caller may not add and keeps one already in the slide', async () => {
  const { store, ports, register, registerAgentTools } = fixture();
  const authorize = vi.fn(() => { throw new Error('Not shared with this chat.'); });
  Object.assign(ports.assets, { authorize });
  registerAgentTools();
  const run = agentRunner(register);
  const slide = { layout: 'image' as const, title: 'Photo', notes: '', image: { reference: libraryId(1), alt: '' } };
  const deck = store.create({ title: 'Deck', slides: [slide] });
  const target = { id: deck.id, slideId: deck.slides[0]!.id };
  await run('deck.update_slide', { ...target, revision: deck.revision, patch: { title: 'New title' } });
  expect(authorize).not.toHaveBeenCalled();
  const revision = store.get(deck).revision;
  const hidden = { ...slide, image: { reference: libraryId(2), alt: '' } };
  for (const [id, input] of [
    ['deck.add_slide', { id: deck.id, revision, slide: hidden }],
    ['deck.update_slide', { ...target, revision, patch: { image: hidden.image } }],
    ['deck.set_style', { id: deck.id, revision, style: { header: `<img src="${libraryId(2)}">` } }],
    ['deck.create', { title: 'Other', slides: [hidden] }],
  ] as const) await expect(run(id, input)).rejects.toThrow('Not shared with this chat.');
  expect(store.get(deck).revision).toBe(revision);
  expect(store.list()).toHaveLength(1);
});

it('asks again about a reference the slide already had when its layout changes', async () => {
  const { store, ports, register, registerAgentTools } = fixture();
  const authorize = vi.fn(() => { throw new Error('Not shared with this chat.'); });
  Object.assign(ports.assets, { authorize });
  registerAgentTools();
  const image = { reference: libraryId(1), alt: '' };
  const deck = store.create({ title: 'Deck', slides: [{ layout: 'image', title: 'Photo', notes: '', image }] });
  await expect(agentRunner(register)('deck.update_slide', {
    id: deck.id, revision: deck.revision, slideId: deck.slides[0]!.id,
    patch: { layout: 'html', html: `<img src="${libraryId(1)}">`, section: '', footnote: '', chrome: true },
  })).rejects.toThrow('Not shared with this chat.');
  expect(store.get(deck).revision).toBe(deck.revision);
});

it('keeps chart data and slide previews to the screen', async () => {
  const { registry, ports, register, registerAgentTools } = fixture();
  registerAgentTools();
  for (const id of ['deck.chart', 'deck.preview']) {
    expect(registry.list({}).find((tool) => tool.id === id)?.metadata?.callerScope).toBe('authenticated-frontend');
  }
  const source = { reference: libraryId(1), worksheet: 'Sheet1', range: 'A1:B2', headers: true };
  await expect(agentRunner(register)('deck.chart', { source })).rejects.toThrow('only from the Slides page');
  expect(ports.assets.chart).not.toHaveBeenCalled();
});

it('keeps the twenty latest versions of a deck for undo', () => {
  const { store } = fixture();
  let deck = store.create({ title: 'Version 0', slides: [{ layout: 'image', title: 'Photo', notes: '', image: { reference: libraryId(1), alt: '' } }] });
  for (let n = 1; n <= 30; n += 1) deck = store.edit({ type: 'rename', id: deck.id, revision: deck.revision, title: `Version ${n}` });
  let undone = 0;
  for (; deck.canUndo; undone += 1) deck = store.edit({ type: 'undo', id: deck.id, revision: deck.revision });
  expect(undone).toBe(20);
  expect(deck.title).toBe('Version 10');
});

it('saves an imported deck and emits its chat preview', async () => {
  const { store, ports, registry, register } = fixture();
  const emitSurface = vi.fn();
  const deckImport = {
    open: vi.fn(async () => ({ name: 'Imported outline.pptx', bytes: new Uint8Array() })),
    read: vi.fn(async () => ({ size: { width: 960, height: 540 }, slides: [{ shapes: [], notes: [] }], themes: [], images: [] })),
    savePictures: vi.fn(),
  };
  registerSlidesTools({
    ...ports, deckImport, registry: { ...registry, register },
    policy: { authorize: () => 'allow' }, caller: () => ({ actor: 'agent' }),
  });
  const tool = register.mock.calls.find(([entry]) => entry.descriptor.id === 'deck.import')![0];
  const input: ToolExecutionContext = {
    executionId: 'import', run: { id: 'run' }, principal: { id: 'user' }, signal: new AbortController().signal,
    input: { source: 'shared-presentation' },
  };
  const result = await tool.handler(input, { emitSurface });
  const deck = store.list()[0]!;
  expect(result).toMatchObject({ id: deck.id, title: 'Imported outline', surfaceId: expect.any(String) });
  expect(emitSurface).toHaveBeenCalledTimes(2);
  expect(emitSurface.mock.calls[1]?.[0]).toMatchObject({
    channel: 'a2ui',
    payload: { message: { updateComponents: { components: [{ deckId: deck.id, title: 'Imported outline' }] } } },
  });
});

it('reads saved snapshots newest first and can undo a restore through the frontend commands', async () => {
  const { store, ports, registry, register } = fixture();
  registerSlidesTools({
    ...ports, registry: { ...registry, register }, policy: { authorize: () => 'allow' }, caller: () => ({ actor: 'user' }),
  });
  const run = agentRunner(register);
  const initial = store.create({ title: 'Opening' });
  const { id } = initial;
  const edited = store.edit({ type: 'rename', id, revision: initial.revision, title: 'Middle' });
  const current = store.edit({ type: 'rename', id, revision: edited.revision, title: 'Latest' });
  const target = { id, revision: current.revision };
  await expect(run('deck.history', { id, revision: edited.revision })).rejects.toMatchObject({ code: 'stale-revision' });
  await expect(run('deck.history', target)).resolves.toMatchObject([{ title: 'Middle' }, { title: 'Opening' }]);
  await expect(run('deck.restore', { ...target, version: 2 })).rejects.toMatchObject({ code: 'invalid-data' });
  await expect(run('deck.restore', { ...target, version: 1 })).resolves.toMatchObject({
    title: 'Opening', slides: initial.slides, revision: current.revision + 1, canUndo: true,
  });
  await expect(run('deck.restore', { ...target, version: 0 })).rejects.toMatchObject({ code: 'stale-revision' });
  await expect(run('deck.undo', { id, revision: current.revision + 1 })).resolves.toMatchObject({ title: 'Latest', slides: current.slides });
});

it('keeps history and restores scoped to the authenticated frontend', async () => {
  const { store, register, registry, registerAgentTools } = fixture();
  registerAgentTools();
  const { id, revision } = store.create({ title: 'Saved' });
  const run = agentRunner(register);
  for (const [command, input] of [['deck.history', { id, revision }], ['deck.restore', { id, revision, version: 0 }]] as const) {
    expect(registry.list({}).find((tool) => tool.id === command)?.metadata?.callerScope).toBe('authenticated-frontend');
    await expect(run(command, input)).rejects.toThrow('only from the Slides page');
  }
});
