import { Validator } from '@cfworker/json-schema';
import { createToolRegistry } from '@jini-ai/core';
import { createToolExecutor } from '@jini-ai/daemon';
import { scanHtmlRegions } from '@jini-ai/vibecoding/html/node';
import { expect, it, vi } from 'vitest';
import { createCanvasHtmlPort, createDesignCanvas, designCommandSchemas, type CanvasVectorItem, type DesignCommandId, type DesignCommandInput } from '../index.js';
import { revisionLegacyScreens } from '../screen-revisions.js';
import { createMemoryCanvasStore } from '../test-support/memory-store.js';
import { designFixture } from './design-fixture.js';

it('rejects stale screen edits while retaining independent sketch changes', async () => {
  const { dependencies, store } = designFixture();
  const canvas = createDesignCanvas(dependencies, {
    designCommands: {
      ids: { newId: () => 'allocated-mark' },
      authorize: async ({ appId, boardId }) => {
        expect(appId).toBe('app');
        return { boardId, principal: dependencies.principal, run: { id: 'command-turn' } };
      },
    },
  });
  const board = { appId: 'app', boardId: 'demo' };
  const target = { ...board, screenId: 'start' };
  const first = await canvas.commands.readScreen(target);
  const stale = await canvas.commands.readScreen(target);
  expect(await canvas.commands.mutate({ ...board, mutation: { command: 'sketch.add', kind: 'note', x: 2, y: 3, text: 'Keep' } }))
    .toMatchObject({ boardRevision: 1, value: { id: 'allocated-mark', text: 'Keep' } });
  const edit = { command: 'screen.update', screenId: first.id, revision: first.revision, patch: { title: 'Current' } } as const;
  expect(await canvas.commands.mutate({ ...board, mutation: edit }))
    .toMatchObject({ boardRevision: 2, value: { id: 'start', title: 'Current', revision: 1 } });
  await expect(canvas.commands.mutate({ ...board, mutation: { ...edit, revision: stale.revision, patch: { title: 'Stale' } } }))
    .rejects.toThrow('The design screen changed');
  expect(await store.read({ boardId: 'demo' })).toMatchObject({
    revision: 2, items: [{ id: 'allocated-mark', text: 'Keep' }],
    screens: [{ id: 'start', title: 'Current', revision: 1 }, { id: 'detail' }],
  });
  expect((await canvas.commands.readScreen({ ...board, screenId: 'detail' })).revision).toBe(0);
});

it('adds a note as long as the shared text limit allows', async () => {
  const { dependencies } = designFixture();
  const commands = createDesignCanvas(dependencies, {
    designCommands: {
      ids: { newId: () => 'long-note' },
      authorize: async ({ boardId }) => ({ boardId, principal: dependencies.principal, run: { id: 'note-turn' } }),
    },
  }).commands;
  const text = 'n'.repeat(1_000);
  await expect(commands.mutate({ appId: 'app', boardId: 'demo', mutation: { command: 'sketch.add', kind: 'note', x: 0, y: 0, text } }))
    .resolves.toMatchObject({ value: { text } });
});

it('arranges only selected records and retains a removed screen ID in Trash', async () => {
  const { dependencies, store } = designFixture();
  let allocated = 'copy';
  const commands = createDesignCanvas({ ...dependencies, now: () => 42 }, {
    designCommands: {
      ids: { newId: () => allocated },
      authorize: async ({ boardId }) => ({ boardId, principal: dependencies.principal, run: { id: 'layout-turn' } }),
    },
  }).commands;
  const board = { appId: 'app', boardId: 'demo' };
  expect(await commands.mutate({ ...board, mutation: { command: 'screen.duplicate', screenId: 'start', revision: 0 } }))
    .toMatchObject({ boardRevision: 1, value: { id: 'copy', title: 'Screen copy', x: 832, revision: 0 } });
  expect(await commands.mutate({ ...board, expectedBoardRevision: 1, mutation: { command: 'board.arrange',
    items: [{ id: 'copy', x: 1, y: 2, scale: 0.2 }, { id: 'start', x: 0, y: 0 }] } }))
    .toEqual({ boardRevision: 2, value: { moved: ['copy'] } });
  const removal = { command: 'screen.remove', screenId: 'copy', revision: 1 } as const;
  await expect(commands.mutate({ ...board, expectedBoardRevision: 1, mutation: removal })).rejects.toThrow('The design board changed');
  await expect(commands.mutate({ ...board, mutation: removal }))
    .resolves.toMatchObject({ boardRevision: 3, value: { id: 'copy', revision: 2 } });
  allocated = 'copy';
  await expect(commands.mutate({ ...board, mutation: { command: 'sketch.add', kind: 'box', x: 0, y: 0 } }))
    .rejects.toThrow('The host allocated an existing canvas ID');
  expect(await store.read({ boardId: 'demo' })).toMatchObject({
    revision: 3, items: [], screens: [{ id: 'start' }, { id: 'detail' }],
    screenTrash: [{ id: 'copy', screen: { id: 'copy', revision: 2 }, deletedAt: 42 }],
  });
  expect((await commands.readScreen({ ...board, screenId: 'start' })).revision).toBe(0);
});

it.each([
  ['phone', 390, 844], ['tablet', 768, 1024], ['desktop', 1440, 900],
] as const)('preserves authorized host creation and the %s frame default', async (frame, width, height) => {
  const { dependencies, store, seed } = designFixture();
  const turn = { boardId: seed.id, principal: dependencies.principal, run: { id: 'host-turn' } };
  const denied = new Error('App cannot edit this board');
  const authorize = vi.fn().mockRejectedValueOnce(denied).mockResolvedValue(turn);
  const newId = vi.fn(() => 'allocated-screen');
  const { commands } = createDesignCanvas(dependencies, { designCommands: { authorize, ids: { newId } } });
  const ref = { appId: 'app', boardId: 'alias' };
  const mutation = { command: 'screen.add', title: 'New', html: '<p>New</p>', frame } as const;
  await expect(commands.mutate({ ...ref, mutation })).rejects.toBe(denied);
  expect(newId).not.toHaveBeenCalled();
  expect(await store.read(turn)).toEqual(seed);
  expect(await store.checkpoints(turn)).toEqual([]);

  const screen = { id: 'allocated-screen', frame, width, height, viewportWidth: width,
    title: 'New', html: '<p>New</p>', x: 0, y: 0, revision: 0 };
  await expect(commands.mutate({ ...ref, mutation })).resolves.toEqual({ boardRevision: 1, value: screen });
  await expect(commands.readScreen({ ...ref, screenId: screen.id })).resolves.toEqual(screen);
  expect(authorize.mock.calls).toEqual([
    [{ ...ref, operation: 'screen.add' }, {}],
    [{ ...ref, operation: 'screen.add' }, {}],
    [{ ...ref, operation: 'read' }, {}],
  ]);
  await store.finishTurn({ ...turn, status: 'completed' });
  expect(await store.checkpoints(turn)).toMatchObject([{ before: { revision: 0 }, after: { revision: 1 } }]);
});

it('preserves the explicit deletion fence and prior Trash when canonicalizing a screen plan', () => {
  const { seed } = designFixture();
  const screen = { ...seed.screens[1]!, revision: 4 };
  const prior = { id: 'old', screen: { ...screen, id: 'old' }, deletedAt: 12 };
  const deleted = { id: screen.id, screen: { ...screen, revision: 5 }, deletedAt: 42 };
  const before = { ...seed, screens: [seed.screens[0]!, screen], screenTrash: [prior] };
  const next = { ...seed, screens: [seed.screens[0]!], screenTrash: [deleted] };
  const canonical = revisionLegacyScreens(before, next, () => 99);
  expect(canonical.screenTrash).toEqual([prior, deleted]);
  expect(canonical.screenTrash?.[0]).toBe(prior);
  expect(canonical.screenTrash?.[1]).toBe(deleted);
});

it('fences a revision-4 screen across removal and confirmed restoration without changing a sketch', async () => {
  const { dependencies, seed, store } = designFixture();
  const turn = { boardId: seed.id, principal: dependencies.principal, run: { id: 'remove' } };
  let allocated = 'note';
  const designCommands = { ids: { newId: () => allocated }, authorize: async () => turn };
  const { commands, register } = createDesignCanvas({ ...dependencies, now: () => 42 }, { designCommands });
  const ref = { appId: 'app', boardId: seed.id };
  const mark = { id: 'note', kind: 'note', x: 2, y: 3, text: 'Keep', width: 160, height: 96 } as const;
  const drawing = [{ id: 'stroke', type: 'freedraw', x: 4, y: 5, version: 1 }];
  const screen = { ...seed.screens[1]!, revision: 4 };
  await store.commit({ ...turn, run: { id: 'seed-screen' }, expectedRevision: 0,
    next: { ...seed, revision: 1, screens: [seed.screens[0]!, screen], items: [mark], drawing } });
  await store.finishTurn({ ...turn, run: { id: 'seed-screen' }, status: 'completed' });

  await expect(commands.mutate({ ...ref, mutation: { command: 'screen.remove', screenId: screen.id, revision: 4 } }))
    .resolves.toEqual({ boardRevision: 2, value: { ...screen, revision: 5 } });
  await store.finishTurn({ ...turn, status: 'completed' });
  const removed = { ...seed, revision: 2, screens: [seed.screens[0]!], items: [mark], drawing,
    screenTrash: [{ id: screen.id, screen: { ...screen, revision: 5 }, deletedAt: 42 }] };
  expect(await store.read(turn)).toEqual(removed);

  allocated = screen.id;
  await expect(commands.mutate({ ...ref, mutation: { command: 'screen.add', title: 'Reuse', frame: 'phone', html: '' } }))
    .rejects.toMatchObject({ code: 'canvas.screen.id', message: 'The host allocated an existing canvas ID. Allocated ID detail is already reserved. Details: canvas.screen.id' });
  expect(await store.read(turn)).toEqual(removed);
  const history = await store.checkpoints(turn);
  expect(history).toHaveLength(2);
  expect(history[1]?.after).toEqual(removed);

  const registry = createToolRegistry({});
  register({ registry });
  const executor = createToolExecutor({ registry }, { delegate: { onConfirm: () => 'confirm' } });
  const checkpointId = history[1]!.id;
  await expect(executor.execute({ ...turn, run: { id: 'diff' }, toolId: 'design.checkpoint.diff',
    input: { boardId: seed.id, checkpointId } }))
    .resolves.toMatchObject({ status: 'completed', output: [{ kind: 'screen', id: screen.id, change: 'removed' }] });
  expect(await store.checkpoints(turn)).toEqual(history);

  const run = { id: 'restore' };
  await expect(executor.execute({ ...turn, run, toolId: 'design.checkpoint.restore',
    input: { boardId: seed.id, checkpointId, expectedRevision: 2 } }))
    .resolves.toMatchObject({ status: 'completed', output: { revision: 3 } });
  const restored = { ...seed, revision: 3, screens: [seed.screens[0]!, { ...screen, revision: 6 }], items: [mark], drawing, screenTrash: [] };
  expect(await store.read(turn)).toEqual(restored);
  expect(await store.checkpoints(turn)).toMatchObject([
    { after: { revision: 1 } }, { after: removed }, { status: 'restore', before: removed, after: restored },
  ]);
});

it('advances the fence when a checkpoint discards an active screen and later brings it back', () => {
  const { seed } = designFixture();
  const screen = { ...seed.screens[1]!, revision: 4 };
  const before = { ...seed, screens: [seed.screens[0]!, screen] };
  const historical = { ...seed, screens: [seed.screens[0]!],
    screenTrash: [{ id: screen.id, screen: { ...screen, revision: 1 }, deletedAt: 12 }] };
  const removed = revisionLegacyScreens(before, historical, () => 42);
  expect(removed.screenTrash).toEqual([{ id: screen.id, screen: { ...screen, revision: 5 }, deletedAt: 42 }]);
  const restored = revisionLegacyScreens(removed, seed, () => 99);
  expect(restored.screens).toEqual([seed.screens[0], { ...screen, revision: 6 }]);
  expect(restored.screenTrash).toEqual([]);
});

it('keeps the host snapshot and history when a screen plan is aborted or misses the store CAS', async () => {
  const { dependencies, store, seed } = designFixture();
  const commit = vi.fn(async () => false);
  const authorize = vi.fn(async () => ({ boardId: seed.id, principal: dependencies.principal, run: { id: 'miss' } }));
  const newId = vi.fn(() => 'allocated-screen');
  const { commands } = createDesignCanvas({ ...dependencies, store: { ...store, commit } }, {
    designCommands: { authorize, ids: { newId } },
  });
  const request = { appId: 'app', boardId: seed.id,
    mutation: { command: 'screen.add', title: 'New', frame: 'phone', html: '' } } as const;
  const reason = new Error('Cancelled');
  await expect(commands.mutate(request, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  expect(authorize).not.toHaveBeenCalled();
  expect(newId).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();

  await expect(commands.mutate(request)).rejects.toMatchObject({
    code: 'canvas.commit.conflict',
    message: 'The design revision or turn changed. Read the board again before making a new edit. Details: canvas.commit.conflict',
  });
  expect(commit).toHaveBeenCalledTimes(1);
  expect(newId).toHaveBeenCalledTimes(1);
  expect(await store.read(request)).toEqual(seed);
  expect(await store.checkpoints(request)).toEqual([]);
});

it('applies the host title, initial revision, scale and gap to persisted screen commands', async () => {
  const { dependencies } = designFixture();
  let allocated = 'new-screen';
  const { commands } = createDesignCanvas(dependencies, {
    designCommands: {
      ids: { newId: () => allocated },
      authorize: async ({ boardId }) => ({ boardId, principal: dependencies.principal, run: { id: 'policy-turn' } }),
      policy: {
        duplicateTitle: title => title.slice(0, 93) + ' (copy)',
        startingRevision: 1,
        duplicateOffsetPx: screen => screen.width * (screen.scale ?? 1) + 48,
        bumpRevisionOnNoOpPatch: true,
      },
    },
  });
  const board = { appId: 'app', boardId: 'demo' };
  const title = 'A'.repeat(100);
  expect(await commands.mutate({ ...board, mutation: { command: 'screen.add', title, frame: 'phone', html: '<h1>Screen</h1>', x: 25 } }))
    .toMatchObject({ boardRevision: 1, value: { id: allocated, revision: 1 } });
  await commands.mutate({ ...board, mutation: { command: 'board.arrange', items: [{ id: allocated, x: 25, y: 0, scale: 0.5 }] } });
  expect(await commands.mutate({ ...board, mutation: { command: 'screen.update', screenId: allocated, revision: 2, patch: { title } } }))
    .toMatchObject({ boardRevision: 3, value: { revision: 3, title } });
  const sourceId = allocated;
  allocated = 'new-copy';
  expect(await commands.mutate({ ...board, mutation: { command: 'screen.duplicate', screenId: sourceId, revision: 3 } }))
    .toMatchObject({ boardRevision: 4, value: { id: allocated, title: 'A'.repeat(93) + ' (copy)', revision: 1, x: 268 } });
  expect(await commands.readScreen({ ...board, screenId: allocated }))
    .toMatchObject({ title: 'A'.repeat(93) + ' (copy)', revision: 1, x: 268, html: '<h1>Screen</h1>' });
});

it.each([false, true])('keeps a no-op patch unchanged and places a copy with a custom offset (scale width: %s)', async scaleWidth => {
  const { dependencies } = designFixture();
  const { commands } = createDesignCanvas(dependencies, {
    designCommands: {
      ids: { newId: () => 'copy' },
      authorize: async ({ boardId }) => ({ boardId, principal: dependencies.principal, run: { id: 'layout-turn' } }),
      policy: { duplicateOffsetPx: scaleWidth ? screen => screen.width * (screen.scale ?? 1) + 12.5 : 812.5 },
    },
  });
  const board = { appId: 'app', boardId: 'demo' };
  await commands.mutate({ ...board, mutation: { command: 'board.arrange', items: [{ id: 'start', x: 0, y: 0, scale: 0.5 }] } });
  expect(await commands.mutate({ ...board, mutation: { command: 'screen.update', screenId: 'start', revision: 1, patch: {} } }))
    .toMatchObject({ boardRevision: 1, value: { revision: 1 } });
  expect(await commands.mutate({ ...board, mutation: { command: 'screen.duplicate', screenId: 'start', revision: 1 } }))
    .toMatchObject({ boardRevision: 2, value: { x: scaleWidth ? 412.5 : 812.5, revision: 0 } });
});

it('admits the 250th sketch mark with a full vector budget', async () => {
  const { dependencies, seed, store } = designFixture();
  const turn = { boardId: seed.id, principal: dependencies.principal, run: { id: 'mark-budget' } };
  const frame = { x: 0, y: 0, width: 10, height: 10 };
  const marks = Array.from({ length: 249 }, (_, i) => ({ ...frame, id: `mark-${i}`, kind: 'note' as const }));
  const vectors = Array.from({ length: 250 }, (_, i): CanvasVectorItem => ({ ...frame, id: `vector-${i}`, kind: 'vector',
    path: { d: 'M 0 0 L 10 0 L 10 10 Z', fillRule: 'nonzero', viewWidth: 10, viewHeight: 10 },
    fill: '#000000', stroke: 'none' }));
  expect(await store.commit({ ...turn, expectedRevision: 0,
    next: { ...seed, revision: 1, items: [...vectors, ...marks] } })).toBe(true);
  await store.finishTurn({ ...turn, status: 'completed' });
  const { commands } = createDesignCanvas(dependencies, { designCommands: {
    ids: { newId: () => 'last-mark' },
    authorize: async () => ({ ...turn, run: { id: 'add-mark' } }),
  } });
  const input = { appId: 'app', boardId: seed.id, mutation: { command: 'sketch.add', kind: 'box', x: 0, y: 0 } } as const;
  await expect(commands.mutate(input)).resolves.toMatchObject({ boardRevision: 2, value: { id: 'last-mark' } });
  await expect(commands.mutate(input)).rejects.toMatchObject({ code: 'canvas.input.field', message: expect.stringContaining('This board already has 250 marks.') });
  expect((await store.read({ boardId: seed.id }))?.items).toEqual([
    ...vectors, ...marks, { id: 'last-mark', kind: 'box', x: 0, y: 0, width: 160, height: 96 },
  ]);
});

it('creates and copies screens through the executor with independent props and optional outgoing links', async () => {
  const { seed, dependencies } = designFixture();
  const screen = { ...seed.screens[0]!, revision: 4, scale: 0.5, css: 'h1 { color: red }',
    html: '<h1 data-agent-element="title"><span data-prop="label">Old</span><i data-prop="show" hidden>Icon</i></h1>',
  };
  const instance = { screenId: screen.id, handle: 'title', componentId: 'heading', props: { label: 'Old', show: false } };
  const outgoing = { id: 'self-link', screenId: screen.id, handle: 'title', targetId: screen.id, action: 'navigate' } as const;
  const incoming = { ...outgoing, id: 'incoming', screenId: 'detail' };
  const mark = { id: 'mark', kind: 'box', x: 440, y: 20, width: 120, height: 80, scale: 2 } as const;
  const detail = { ...seed.screens[1]!, y: -1000, html: '<p data-agent-element="title">Detail</p>' };
  const store = createMemoryCanvasStore({ boards: [{ ...seed, screens: [screen, detail],
    components: [{ id: 'heading', text: 'Old', html: '<span data-prop="label">Old</span><i data-prop="show">Icon</i>',
      properties: { label: 'text', show: 'boolean' } }],
    instances: [instance], hotspots: [outgoing, incoming], items: [mark],
  }] });
  const commit = vi.spyOn(store, 'commit');
  const ids = ['phone', 'none', 'copy', 'copied-link', 'self', 'redirected-link'].values();
  const newId = vi.fn(() => ids.next().value!);
  const turn = { boardId: seed.id, principal: dependencies.principal, run: { id: 'screen-tool-turn' } };
  const html = createCanvasHtmlPort({ scan: scanHtmlRegions });
  let allowed = false;
  const ports = { ...dependencies, store, html, policy: { authorize: () => allowed ? 'allow' as const : 'deny' as const } };
  const registry = createToolRegistry({});
  const canvas = createDesignCanvas(ports, { designCommands: { ids: { newId }, authorize: async () => turn } });
  canvas.register({ registry });
  const executor = createToolExecutor({ registry });
  const execute = (toolId: DesignCommandId, input: unknown) => executor.execute({ ...turn, toolId, input });

  const create = { boardId: seed.id, expectedRevision: 0, title: 'Phone', frame: 'phone',
    viewportWidth: 320, html: '<p>Phone</p>', css: 'p { color: blue }' } satisfies DesignCommandInput<'design.screen.create'>;
  const duplicate = { boardId: seed.id, expectedRevision: 1, screenId: screen.id,
    screenRevision: 4 } satisfies DesignCommandInput<'design.screen.duplicate'>;
  const toolIds = ['design.screen.create', 'design.screen.duplicate'] as const;
  const unbound = createDesignCanvas(ports).registrations.map(row => row.descriptor.id);
  for (const toolId of toolIds) {
    expect(unbound).not.toContain(toolId);
    expect(canvas.registrations.find(row => row.descriptor.id === toolId)?.descriptor)
      .toMatchObject({ readOnly: false, sideEffects: 'mutates-durable-state' });
  }
  expect(await execute(toolIds[0], create)).toMatchObject({ status: 'denied' });
  expect(await execute(toolIds[1], { ...duplicate, expectedRevision: 0 })).toMatchObject({ status: 'denied' });
  expect(newId).not.toHaveBeenCalled();
  allowed = true;
  const cases = [
    [toolIds[0], create, { x: 0 }, 'y'],
    [toolIds[0], create, { viewportWidth: 239 }, 'viewportWidth'],
    [toolIds[1], duplicate, { links: false }, 'links'],
  ] as const;
  for (const [toolId, valid, patch, field] of cases) {
    const commandSchema = new Validator(JSON.parse(JSON.stringify(designCommandSchemas[toolId])));
    const invalid = { ...valid, ...patch, expectedRevision: 0 };
    expect(commandSchema.validate(valid).valid).toBe(true);
    expect(commandSchema.validate(invalid).valid).toBe(false);
    expect(await execute(toolId, invalid)).toMatchObject({ status: 'failed', errorKind: 'validation',
      error: expect.stringMatching(new RegExp(field + ' must be .+ Details: canvas.input.field$')),
    });
  }
  const callerId = { ...duplicate, expectedRevision: 0, id: 'caller-chosen' };
  const duplicateSchema = new Validator(JSON.parse(JSON.stringify(designCommandSchemas[toolIds[1]])));
  expect(duplicateSchema.validate(callerId).valid).toBe(false);
  // The core normalizer rejects unknown fields before the Canvas handler runs.
  expect(await execute(toolIds[1], callerId)).toMatchObject({ status: 'failed', errorKind: 'validation',
    error: expect.stringContaining("Unknown input 'id'.") });
  expect(await execute(toolIds[0], create)).toMatchObject({ status: 'completed',
    output: { revision: 1, screenId: 'phone', screenRevision: 0 } });
  expect(await execute('design.screen.elements', { boardId: seed.id, screenId: screen.id })).toMatchObject({
    output: { revision: 1, screenRevision: 4, elements: [{ handle: 'title', textEditable: false }] },
  });
  const beforeFailures = await store.read(turn);
  expect(await execute(toolIds[1], { ...duplicate, screenRevision: 3 })).toMatchObject({ status: 'failed',
    error: expect.stringContaining('Screen start changed. Reload it before editing. Details: canvas.screen.stale') });
  expect(await store.read(turn)).toEqual(beforeFailures);
  expect(commit).toHaveBeenCalledTimes(1);

  expect(await execute(toolIds[1], duplicate)).toMatchObject({ status: 'completed',
    output: { revision: 2, screenId: 'none', screenRevision: 0 } });
  expect(await execute(toolIds[1], { ...duplicate, expectedRevision: 2, links: 'copy', x: 30, y: 900 })).toMatchObject({
    status: 'completed', output: { revision: 3, screenId: 'copy', screenRevision: 0 },
  });
  expect(await execute(toolIds[1], { ...duplicate, expectedRevision: 3, links: 'self', x: 500, y: 900 })).toMatchObject({
    status: 'completed', output: { revision: 4, screenId: 'self', screenRevision: 0 },
  });
  const next = (await store.read(turn))!;
  expect(next.startScreenId).toBe(screen.id);
  expect(next.screens[2]).toMatchObject({ id: 'phone', width: 390, height: 844, viewportWidth: 320, x: 0, y: 0, css: create.css });
  expect(next.screens[3]).toEqual({ ...screen, id: 'none', title: 'Screen copy', x: 712, revision: 0 });
  expect(next.instances).toEqual([instance, ...['none', 'copy', 'self'].map(screenId => ({ ...instance, screenId }))]);
  const planned = commit.mock.calls[1]![0].next;
  expect(planned.instances[1]?.props).not.toBe(planned.instances[0]?.props);
  expect(next.hotspots).toEqual([outgoing, incoming,
    { ...outgoing, id: 'copied-link', screenId: 'copy' },
    { ...outgoing, id: 'redirected-link', screenId: 'self', targetId: 'self' },
  ]);

  // A failed parse must leave the preceding successful checkpoint intact.
  newId.mockReturnValueOnce('invalid');
  const duplicated = '<p data-agent-element="same"></p>'.repeat(2);
  expect(await execute(toolIds[0], { ...create, expectedRevision: 4, html: duplicated })).toMatchObject({ status: 'failed',
    error: expect.stringContaining('Handle same occurs twice or more on invalid. Details: canvas.handle.duplicate') });
  expect(await store.read(turn)).toEqual(next);
  expect(commit).toHaveBeenCalledTimes(4);
  await canvas.finishTurn({ ...turn, status: 'completed' });
  expect(await store.checkpoints(turn)).toMatchObject([{ status: 'completed', before: { revision: 0 }, after: next }]);
});

it('allows hosts to raise the HTML cap for screen add and update above the million-character default', async () => {
  const { dependencies, seed } = designFixture();
  const designCommands = {
    ids: { newId: () => 'large-screen' },
    authorize: async () => ({ boardId: seed.id, principal: dependencies.principal, run: { id: 'html-turn' } }),
  };
  const standard = createDesignCanvas(dependencies, { designCommands }).commands;
  const custom = createDesignCanvas(dependencies, { designCommands, screenHtmlMaxLength: 1_000_002 }).commands;
  const ref = { appId: 'app', boardId: seed.id };
  const html = 'a'.repeat(1_000_001);
  const add = { ...ref, mutation: { command: 'screen.add', title: 'Long', html, frame: 'desktop' } } as const;
  await expect(standard.mutate(add)).rejects.toThrow('up to 1000000 characters');
  await expect(custom.mutate(add)).resolves.toMatchObject({ value: { id: 'large-screen', html } });
  const update = { ...ref, mutation: { command: 'screen.update', screenId: 'large-screen', revision: 0, patch: { html: html + 'b' } } } as const;
  await expect(standard.mutate(update)).rejects.toThrow('up to 1000000 characters');
  await expect(custom.mutate(update)).resolves.toMatchObject({ value: { html: html + 'b' } });
});

it('adds and updates screen HTML up to one million characters by default', async () => {
  const { dependencies, seed } = designFixture();
  const commands = createDesignCanvas(dependencies, { designCommands: {
    ids: { newId: () => 'large-screen' },
    authorize: async () => ({ boardId: seed.id, principal: dependencies.principal, run: { id: 'html-turn' } }),
  } }).commands;
  const ref = { appId: 'app', boardId: seed.id };
  const html = 'a'.repeat(1_000_000);
  await expect(commands.mutate({ ...ref, mutation: { command: 'screen.add', title: 'Long', html, frame: 'desktop' } }))
    .resolves.toMatchObject({ value: { id: 'large-screen', html } });
  const changed = 'b' + html.slice(1);
  await expect(commands.mutate({ ...ref, mutation: {
    command: 'screen.update', screenId: 'large-screen', revision: 0, patch: { html: changed },
  } })).resolves.toMatchObject({ value: { html: changed } });
});
