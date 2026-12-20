import { createToolRegistry } from '@jini-ai/core';
import { createToolExecutor } from '@jini-ai/daemon';
import { scanHtmlRegions } from '@jini-ai/vibecoding/html/node';
import { expect, it } from 'vitest';
import { createSourceAnalysis } from '../adapters/parse5/index.js';
import { createCanvasHtmlPort, createDesignCanvas, type DesignCommandInput } from '../index.js';
import { createMemoryCanvasStore } from '../test-support/memory-store.js';
import { designFixture } from './design-fixture.js';

it('clears previous layout and sizing while preserving authored styles in one turn', async () => {
  const { seed, dependencies } = designFixture();
  const original = '<section data-agent-element="container"><span data-agent-element="child" style="display:inline-block;color:red">Child</span></section>';
  const store = createMemoryCanvasStore({ boards: [{ ...seed, screens: [{ ...seed.screens[0]!, html: original }] }] });
  const canvas = createDesignCanvas({
    ...dependencies, store, html: createCanvasHtmlPort({ scan: scanHtmlRegions, analyze: createSourceAnalysis() }),
  });
  const registry = createToolRegistry({});
  canvas.register({ registry });
  const executor = createToolExecutor({ registry }, { delegate: {} });
  const turn = { boardId: seed.id, principal: dependencies.principal, run: { id: 'layout' } };
  const address = { boardId: seed.id, screenId: 'start' };
  const setLayout = (input: Omit<DesignCommandInput<'design.screen.setLayout'>, 'boardId' | 'screenId'>) =>
    executor.execute({ ...turn, toolId: 'design.screen.setLayout', input: { ...address, ...input } });
  const readLayout = () => executor.execute({ ...turn, toolId: 'design.screen.layout', input: address });
  const savedHtml = async () => (await store.read({ boardId: seed.id }))!.screens[0]!.html;
  const declarations = (properties: Record<string, string>) => Object.entries(properties).map(([property, value]) =>
    ({ property, value, important: false }));

  expect(await setLayout({ handle: 'container', expectedRevision: 0, container: { mode: 'stack', direction: 'column', wrap: true } }))
    .toMatchObject({ status: 'completed', output: { revision: 1 } });
  expect(await setLayout({ handle: 'container', expectedRevision: 1, container: { mode: 'grid', columns: 3, rows: 2 } }))
    .toMatchObject({ status: 'completed', output: { revision: 2 } });
  expect((await readLayout()).output).toMatchObject({ revision: 2, entries: [
    { handle: 'container', mode: 'grid', declarations: expect.arrayContaining(declarations({
      'grid-template-columns': 'repeat(3, minmax(0, 1fr))',
    })) },
    { handle: 'child' },
  ] });

  const gridHtml = await savedHtml();
  expect(gridHtml).not.toMatch(/flex-(?:direction|wrap)/u);
  const invalidContainers = [
    [{ mode: 'grid', columns: 25 }, 'container.columns'],
    [{ mode: 'grid', columns: 3, direction: 'row' }, 'container.direction'],
    [{ mode: 'stack', gap: 'url(example)' }, 'container.gap'],
  ] as const;
  for (const [container, field] of invalidContainers) {
    const result = await executor.execute({ ...turn, toolId: 'design.screen.setLayout',
      input: { ...address, handle: 'container', expectedRevision: 2, container } });
    expect(result).toMatchObject({ status: 'failed', errorKind: 'validation', error: expect.stringContaining(field) });
    expect(result).toMatchObject({ error: expect.stringMatching(/Details: canvas\.input\.field$/u) });
  }
  expect(await savedHtml()).toBe(gridHtml);

  expect(await setLayout({ handle: 'container', expectedRevision: 2, container: { mode: 'none' } }))
    .toMatchObject({ status: 'completed', output: { revision: 3 } });
  for (const [offset, child] of ([
    { sizing: 'fill' }, { sizing: 'hug' }, { sizing: 'fixed', width: 90, height: 25 },
  ] satisfies NonNullable<DesignCommandInput<'design.screen.setLayout'>['child']>[]).entries()) {
    expect(await setLayout({ handle: 'child', expectedRevision: 3 + offset, child }))
      .toMatchObject({ status: 'completed', output: { revision: 4 + offset } });
    expect((await readLayout()).output).toMatchObject({
      revision: 4 + offset, entries: [{ handle: 'container' }, { handle: 'child', sizing: child.sizing }],
    });
  }
  expect((await readLayout()).output).toMatchObject({ revision: 6, entries: [
    { handle: 'container', mode: 'none', declarations: declarations({ display: 'block' }) },
    { handle: 'child', sizing: 'fixed', declarations: expect.arrayContaining(declarations({
      display: 'inline-block', color: 'red', width: '90px', height: '25px', flex: 'none', 'align-self': 'auto',
    })) },
  ] });
  expect(await savedHtml()).not.toMatch(/min-(?:width|height)|grid-template|flex-(?:direction|wrap)/u);
  await canvas.finishTurn({ ...turn, status: 'completed' });
  expect(await store.checkpoints({ boardId: seed.id })).toMatchObject([
    { status: 'completed', before: { revision: 0 }, after: { revision: 6 } },
  ]);
});
