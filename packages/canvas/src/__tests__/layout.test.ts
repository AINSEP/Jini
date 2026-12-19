import { scanHtmlRegions } from '@jini-ai/vibecoding/html/node';
import { describe, expect, it, vi } from 'vitest';
import type {
  CanvasLayoutPort, CanvasLayoutReport, CanvasSnapshot, DesignCanvas, DesignCanvasDependencies,
} from '../index.js';
import { createCanvasHtmlPort, createDesignCanvas } from '../index.js';
import { parseInlineStyle } from '../commands/inline-style.js';
import { axisEdges, axisTranslation, offsetEdges, pinnedEdges, reportedAnchor } from '../commands/layout.js';
import { createMemoryCanvasStore } from '../test-support/memory-store.js';

const html = [
  '<main data-agent-element="page">',
  '  <section data-agent-element="stack">',
  '    <div data-agent-element="card" style="width: 120px">A</div>',
  '    <div data-agent-element="label">B</div>',
  '  </section>',
  '</main>',
].join('\n');

const seed: CanvasSnapshot = {
  id: 'board',
  revision: 0,
  screens: [{ id: 'screen', html, viewportWidth: 800, width: 800, height: 600, x: 0, y: 0 }],
  hotspots: [],
  components: [],
  instances: [],
  tokens: [],
  items: [],
  drawing: [],
};

type Call = (id: string, input: Record<string, unknown>, target?: DesignCanvas) => Promise<unknown>;

function fixture({ board = seed, layout }: { board?: CanvasSnapshot; layout?: CanvasLayoutPort } = {}) {
  const store = createMemoryCanvasStore({ boards: [board] });
  const principal = { id: 'owner', kind: 'user', roles: [] } as const;
  const dependencies: DesignCanvasDependencies = {
    store,
    policy: { authorize: () => 'allow' as const },
    html: createCanvasHtmlPort({ scan: scanHtmlRegions }),
    ...(layout ? { layout } : {}),
  };
  const canvas = createDesignCanvas(dependencies);
  const call: Call = async (id, input, target = canvas) => {
    const registration = target.registrations.find(({ descriptor }) => descriptor.id === id);
    if (!registration) throw new Error('Missing test command');
    return registration.handler({
      principal, run: { id: 'turn' }, executionId: 'execution',
      signal: new AbortController().signal, input: { boardId: 'board', ...input },
    });
  };
  return { canvas, store, dependencies, call };
}

function styleOf(source: string, handle: string): Record<string, string> {
  const tag = new RegExp(`<[a-z][^>]*data-agent-element="${handle}"[^>]*>`, 'iu').exec(source);
  if (!tag) throw new Error(`Missing element ${handle}`);
  const opening = tag[0]!;
  const style = /style="([^"]*)"/u.exec(opening);
  if (!style) throw new Error(`Missing style on ${handle}`);
  return Object.fromEntries(parseInlineStyle(style[1]!.replaceAll('&quot;', '"')).map(row => [row.property, row.value]));
}

function writer({ call }: { call: Call }) {
  let current = 0;
  return {
    revision: (): number => current,
    async write(command: string, input: Record<string, unknown>): Promise<void> {
      const result = await call(command, { ...input, expectedRevision: current });
      current = (result as { revision: number }).revision;
    },
  };
}

describe('design.screen.setLayout', () => {
  it('registers the layout writes and the read-back with their input contracts', () => {
    const { canvas } = fixture();
    const entry = (id: string) => canvas.registrations.find(({ descriptor }) => descriptor.id === id);
    expect(entry('design.screen.setLayout')?.descriptor).toMatchObject({
      readOnly: false, sideEffects: 'mutates-durable-state',
      inputSchema: { required: ['boardId', 'expectedRevision', 'screenId', 'handle', 'mode'] },
    });
    expect(entry('design.screen.setConstraints')?.descriptor.inputSchema)
      .toMatchObject({ required: ['boardId', 'expectedRevision', 'screenId', 'handle'] });
    expect(entry('design.screen.layout')?.descriptor).toMatchObject({
      readOnly: true, sideEffects: 'none', inputSchema: { required: ['boardId', 'screenId'] },
    });
  });

  it('translates stack auto layout into allowlisted flex declarations', async () => {
    const { call, store } = fixture();
    await call('design.screen.setLayout', {
      screenId: 'screen', handle: 'stack', mode: 'stack', direction: 'column', gap: 8,
      padding: 12, paddingLeft: 4, align: 'center', justify: 'space-between', wrap: true, expectedRevision: 0,
    });
    const saved = await store.read({ boardId: 'board' });
    expect(styleOf(saved!.screens[0]!.html, 'stack')).toEqual({
      display: 'flex', 'flex-direction': 'column', 'flex-wrap': 'wrap', gap: '8px',
      'align-items': 'center', 'justify-content': 'space-between', padding: '12px', 'padding-left': '4px',
    });
    await call('design.screen.setLayout', { screenId: 'screen', handle: 'page', mode: 'stack', wrap: false, expectedRevision: 1 });
    expect(styleOf((await store.read({ boardId: 'board' }))!.screens[0]!.html, 'page')).toEqual({ display: 'flex', 'flex-direction': 'row', 'flex-wrap': 'nowrap' });
  });

  it('builds grid tracks and rejects flex-only fields in grid mode', async () => {
    const { call, store } = fixture();
    await call('design.screen.setLayout', {
      screenId: 'screen', handle: 'stack', mode: 'grid', columns: 3, rows: 2, gap: 16,
      align: 'start', justify: 'center', expectedRevision: 0,
    });
    const saved = await store.read({ boardId: 'board' });
    expect(styleOf(saved!.screens[0]!.html, 'stack')).toEqual({
      display: 'grid', 'grid-template-columns': 'repeat(3, 1fr)', 'grid-template-rows': 'repeat(2, 1fr)',
      gap: '16px', 'align-items': 'flex-start', 'justify-content': 'center',
    });
    await call('design.screen.setLayout', { screenId: 'screen', handle: 'page', mode: 'grid', expectedRevision: 1 });
    expect(styleOf((await store.read({ boardId: 'board' }))!.screens[0]!.html, 'page')).toEqual({ display: 'grid' });
    await expect(call('design.screen.setLayout', { screenId: 'screen', handle: 'stack', mode: 'grid', direction: 'row', expectedRevision: 2 }))
      .rejects.toThrow('Details: canvas.layout.grid-direction');
    await expect(call('design.screen.setLayout', { screenId: 'screen', handle: 'stack', mode: 'grid', wrap: true, expectedRevision: 2 }))
      .rejects.toThrow('Details: canvas.layout.grid-wrap');
    await expect(call('design.screen.setLayout', { screenId: 'screen', handle: 'stack', mode: 'stack', columns: 2, expectedRevision: 2 }))
      .rejects.toThrow('Details: canvas.layout.stack-grid');
    await expect(call('design.screen.setLayout', { screenId: 'screen', handle: 'stack', mode: 'none', gap: 4, expectedRevision: 2 }))
      .rejects.toThrow('Details: canvas.layout.none');
  });

  it('applies hug, fill and fixed child sizing without leaving conflicting dimensions', async () => {
    const { call, store } = fixture();
    const { write } = writer({ call });
    const saved = async () => styleOf((await store.read({ boardId: 'board' }))!.screens[0]!.html, 'label');
    await write('design.screen.setLayout', { screenId: 'screen', handle: 'label', mode: 'stack', sizing: 'hug' });
    expect(await saved()).toMatchObject({ width: 'fit-content', height: 'fit-content', flex: 'none' });
    await write('design.screen.setLayout', { screenId: 'screen', handle: 'label', mode: 'stack', sizing: 'fill' });
    expect(await saved()).toMatchObject({ flex: '1 1 0', 'align-self': 'stretch', width: 'auto', height: 'auto' });
    await write('design.screen.setLayout', { screenId: 'screen', handle: 'label', mode: 'stack', sizing: 'fixed', width: 100, height: 50 });
    expect(await saved()).toMatchObject({ flex: 'none', width: '100px', height: '50px' });
    await write('design.screen.setLayout', { screenId: 'screen', handle: 'label', mode: 'stack', width: 30 });
    expect(await saved()).toMatchObject({ flex: 'none', width: '30px', height: 'auto' });
    await expect(call('design.screen.setLayout', { screenId: 'screen', handle: 'label', mode: 'stack', sizing: 'hug', width: 10, expectedRevision: 4 }))
      .rejects.toThrow('Details: canvas.layout.hug-size');
    await expect(call('design.screen.setLayout', { screenId: 'screen', handle: 'label', mode: 'stack', sizing: 'fill', height: 10, expectedRevision: 4 }))
      .rejects.toThrow('Details: canvas.layout.fill-size');
    await expect(call('design.screen.setLayout', { screenId: 'screen', handle: 'label', mode: 'stack', sizing: 'fixed', expectedRevision: 4 }))
      .rejects.toThrow('Details: canvas.layout.fixed-size');
  });

  it('clears container layout when asked and names each rejected value', async () => {
    const { call, store } = fixture();
    await call('design.screen.setLayout', { screenId: 'screen', handle: 'stack', mode: 'none', padding: 5, expectedRevision: 0 });
    expect(styleOf((await store.read({ boardId: 'board' }))!.screens[0]!.html, 'stack')).toEqual({ display: 'block', padding: '5px' });
    const rejected = [
      [{ mode: 'masonry' }, 'Details: canvas.layout.mode'],
      [{ mode: 7 }, 'Details: canvas.layout.mode'],
      [{ mode: 'stack', direction: 'diagonal' }, 'Details: canvas.layout.direction'],
      [{ mode: 'stack', wrap: 'yes' }, 'Details: canvas.layout.wrap'],
      [{ mode: 'stack', align: 'middle' }, 'Details: canvas.layout.align'],
      [{ mode: 'stack', justify: 'around' }, 'Details: canvas.layout.justify'],
      [{ mode: 'stack', gap: -1 }, 'Details: canvas.layout.gap'],
      [{ mode: 'stack', gap: '8' }, 'Details: canvas.layout.gap'],
      [{ mode: 'stack', gap: Number.NaN }, 'Details: canvas.layout.gap'],
      [{ mode: 'grid', columns: '3' }, 'Details: canvas.layout.columns'],
      [{ mode: 'grid', columns: 0 }, 'Details: canvas.layout.columns'],
      [{ mode: 'grid', columns: 2.5 }, 'Details: canvas.layout.columns'],
      [{ mode: 'grid', rows: 25 }, 'Details: canvas.layout.rows'],
      [{ mode: 'stack', padding: 10_000 }, 'Details: canvas.layout.padding'],
      [{ mode: 'stack', paddingTop: 1.2345 }, 'Details: canvas.layout.padding-top'],
      [{ mode: 'stack', sizing: 'loose' }, 'Details: canvas.layout.sizing'],
    ] as const;
    for (const [input, message] of rejected) {
      await expect(call('design.screen.setLayout', { screenId: 'screen', handle: 'stack', expectedRevision: 1, ...input })).rejects.toThrow(message);
    }
  });
});

describe('design.screen.setConstraints', () => {
  it('pins single edges with defaults, explicit offsets and the opposite edge cleared', async () => {
    const { call, store } = fixture();
    const { write } = writer({ call });
    const saved = async (handle: string) => styleOf((await store.read({ boardId: 'board' }))!.screens[0]!.html, handle);
    await write('design.screen.setConstraints', { screenId: 'screen', handle: 'label', horizontal: 'left' });
    expect(await saved('label')).toMatchObject({ position: 'absolute', left: '0px', right: 'auto' });
    await write('design.screen.setConstraints', { screenId: 'screen', handle: 'card', horizontal: 'right', right: '8px', bottom: '4px' });
    expect(await saved('card')).toMatchObject({ left: 'auto', right: '8px', top: 'auto', bottom: '4px' });
    await write('design.screen.setConstraints', { screenId: 'screen', handle: 'stack', left: '1px', right: '2px' });
    expect(await saved('stack')).toMatchObject({ left: '1px', right: '2px', width: 'auto' });
    await write('design.screen.setConstraints', { screenId: 'screen', handle: 'stack', left: '3px' });
    expect(await saved('stack')).toMatchObject({ left: '3px', right: 'auto' });
    await write('design.screen.setConstraints', { screenId: 'screen', handle: 'stack', bottom: '5px' });
    expect(await saved('stack')).toMatchObject({ bottom: '5px', top: 'auto' });
  });

  it('pins both edges for stretch and scale, defaulting to zero', async () => {
    const { call, store } = fixture();
    const { write } = writer({ call });
    const saved = async (handle: string) => styleOf((await store.read({ boardId: 'board' }))!.screens[0]!.html, handle);
    await write('design.screen.setConstraints', { screenId: 'screen', handle: 'label', horizontal: 'stretch', vertical: 'stretch' });
    expect(await saved('label')).toMatchObject({ left: '0px', right: '0px', top: '0px', bottom: '0px' });
    await write('design.screen.setConstraints', { screenId: 'screen', handle: 'card', horizontal: 'stretch', vertical: 'stretch', left: '6px', right: '7px', top: '8px', bottom: '9px' });
    expect(await saved('card')).toMatchObject({ left: '6px', right: '7px', top: '8px', bottom: '9px' });
    await write('design.screen.setConstraints', { screenId: 'screen', handle: 'stack', horizontal: 'scale', vertical: 'scale' });
    expect(await saved('stack')).toMatchObject({ left: '0%', right: '0%', top: '0%', bottom: '0%', width: 'auto', height: 'auto' });
    await write('design.screen.setConstraints', { screenId: 'screen', handle: 'page', horizontal: 'scale', vertical: 'scale', left: '5%', right: '10%', top: '2%', bottom: '3%' });
    expect(await saved('page')).toMatchObject({ left: '5%', right: '10%', top: '2%', bottom: '3%' });
  });

  it('stretches only the edited axis and preserves the other centered dimension', async () => {
    const { call, store } = fixture();
    const { write } = writer({ call });
    const target = { screenId: 'screen', handle: 'card' };
    const saved = async () => styleOf((await store.read({ boardId: 'board' }))!.screens[0]!.html, 'card');
    await write('design.screen.setLayout', { ...target, mode: 'none', sizing: 'fixed', width: 120, height: 40 });
    await write('design.screen.setConstraints', { ...target, horizontal: 'center', vertical: 'center' });
    await write('design.screen.setConstraints', { ...target, horizontal: 'stretch' });
    expect(await saved()).toMatchObject({ width: 'auto', height: '40px', top: '50%', translate: '0 -50%' });
    await write('design.screen.setLayout', { ...target, mode: 'none', sizing: 'fixed', width: 120, height: 40 });
    await write('design.screen.setConstraints', { ...target, horizontal: 'center' });
    expect(await saved()).toMatchObject({ translate: '-50% -50%' });
    await write('design.screen.setConstraints', { ...target, vertical: 'stretch' });
    expect(await saved()).toMatchObject({ width: '120px', height: 'auto', left: '50%', translate: '-50% 0' });
  });

  it('centres with translate and clears it when the mode changes', async () => {
    const { call, store } = fixture();
    const { write } = writer({ call });
    const saved = async (handle: string) => styleOf((await store.read({ boardId: 'board' }))!.screens[0]!.html, handle);
    await write('design.screen.setConstraints', { screenId: 'screen', handle: 'label', horizontal: 'center', vertical: 'center' });
    expect(await saved('label')).toMatchObject({ left: '50%', right: 'auto', top: '50%', bottom: 'auto', translate: '-50% -50%' });
    await write('design.screen.setConstraints', { screenId: 'screen', handle: 'label', horizontal: 'left' });
    expect(await saved('label')).toMatchObject({ left: '0px', top: '50%', translate: '0 -50%' });
    await write('design.screen.setConstraints', { screenId: 'screen', handle: 'label', vertical: 'top' });
    expect(await saved('label')).toMatchObject({ left: '0px', translate: '0 0' });
    await write('design.screen.setConstraints', { screenId: 'screen', handle: 'card', position: 'static' });
    expect(await saved('card')).toMatchObject({ position: 'static', left: 'auto', right: 'auto', top: 'auto', bottom: 'auto' });
    expect(await saved('card')).not.toHaveProperty('translate');
    await write('design.screen.setConstraints', { screenId: 'screen', handle: 'card', horizontal: 'center' });
    expect(await saved('card')).toMatchObject({ left: '50%', translate: '-50% 0' });
    await write('design.screen.setConstraints', { screenId: 'screen', handle: 'stack', vertical: 'center' });
    expect(await saved('stack')).toMatchObject({ top: '50%', translate: '0 -50%' });
    await write('design.screen.setConstraints', { screenId: 'screen', handle: 'page', horizontal: 'center' });
    await write('design.screen.setConstraints', { screenId: 'screen', handle: 'page', position: 'static' });
    expect(await saved('page')).toMatchObject({ position: 'static', left: 'auto', right: 'auto', top: 'auto', bottom: 'auto', translate: '0 0' });
  });

  it('names conflicting edges, bad offsets and unsupported options', async () => {
    const { call } = fixture();
    const run = (input: Record<string, unknown>) => call('design.screen.setConstraints', { screenId: 'screen', handle: 'card', expectedRevision: 0, ...input });
    await expect(run({})).rejects.toThrow('Details: canvas.constraints.empty');
    await expect(run({ position: 'static', left: '1px' })).rejects.toThrow('Details: canvas.constraints.static');
    await expect(run({ horizontal: 'center', left: '1px' })).rejects.toThrow('Details: canvas.constraints.center-offset');
    await expect(run({ horizontal: 'left', right: '1px' })).rejects.toThrow('Details: canvas.constraints.conflicting-edge');
    await expect(run({ vertical: 'top', bottom: '1px' })).rejects.toThrow('Details: canvas.constraints.conflicting-edge');
    await expect(run({ horizontal: 'scale', left: '10px' })).rejects.toThrow('Details: canvas.constraints.scale-unit');
    await expect(run({ left: 16 })).rejects.toThrow('Details: canvas.constraints.left');
    await expect(run({ left: 'expression(alert(1))' })).rejects.toThrow('Details: canvas.constraints.left');
    await expect(run({ position: 'flow' })).rejects.toThrow('Details: canvas.constraints.position');
    await expect(run({ horizontal: 'middle' })).rejects.toThrow('Details: canvas.constraints.horizontal');
    await expect(run({ vertical: 'middle' })).rejects.toThrow('Details: canvas.constraints.vertical');
  });
});

function readBack(lines: readonly string[]): CanvasSnapshot {
  return { ...seed, screens: [{ ...seed.screens[0]!, html: lines.join('\n') }] };
}

function entry(report: CanvasLayoutReport, handle: string) {
  const found = report.handles.find(row => row.handle === handle);
  if (!found) throw new Error(`Missing report entry ${handle}`);
  return found;
}

describe('design.screen.layout', () => {
  it('derives container modes, tracks and wrap per handle', async () => {
    const board = readBack([
      '<main data-agent-element="page" style="display: inline-flex; flex-direction: column; gap: 6px; flex-wrap: wrap-reverse; align-items: center; justify-content: space-between"></main>',
      '<section data-agent-element="grid" style="display: grid; grid-template-columns: repeat(4, 1fr)"></section>',
      '<div data-agent-element="explicit" style="display: inline-grid; grid-template-columns: 120px 1fr"></div>',
      '<div data-agent-element="hidden" style="display: none"></div>',
      '<div data-agent-element="nowrap" style="display: flex; flex-wrap: nowrap"></div>',
    ]);
    const { call } = fixture({ board });
    const report = await call('design.screen.layout', { screenId: 'screen' }) as CanvasLayoutReport;
    expect(report).toMatchObject({ revision: 0, screenId: 'screen' });
    expect(report.handles).toHaveLength(5);
    expect(entry(report, 'page')).toMatchObject({
      mode: 'stack', display: 'inline-flex', direction: 'column', gap: '6px', align: 'center',
      justify: 'space-between', wrap: true, sizing: 'auto', position: 'static',
    });
    expect(entry(report, 'grid')).toMatchObject({ mode: 'grid', columns: 4, sizing: 'auto' });
    expect(entry(report, 'explicit')).toMatchObject({ mode: 'grid', display: 'inline-grid', columns: 2 });
    expect(entry(report, 'hidden')).toMatchObject({ mode: 'none' });
    expect(entry(report, 'nowrap')).toMatchObject({ mode: 'stack', wrap: false });
  });

  it('derives child sizing from explicit dimensions, flex and stretch', async () => {
    const board = readBack([
      '<div data-agent-element="hug" style="width: fit-content"></div>',
      '<div data-agent-element="fixed" style="height: 120px"></div>',
      '<div data-agent-element="filled" style="flex: 1 1 0"></div>',
      '<div data-agent-element="stretched" style="align-self: stretch"></div>',
      '<div data-agent-element="plain"></div>',
    ]);
    const { call } = fixture({ board });
    const report = await call('design.screen.layout', { screenId: 'screen' }) as CanvasLayoutReport;
    expect(entry(report, 'hug').sizing).toBe('hug');
    expect(entry(report, 'fixed').sizing).toBe('fixed');
    expect(entry(report, 'filled').sizing).toBe('fill');
    expect(entry(report, 'stretched').sizing).toBe('fill');
    expect(entry(report, 'plain').sizing).toBe('auto');
  });

  it('derives each constraint pair from edges, shorthand and translate', async () => {
    const board = readBack([
      '<div data-agent-element="pinned" style="position: absolute; left: 50%; top: 20px; translate: -50%"></div>',
      '<div data-agent-element="scaled" style="position: absolute; inset: 10% 20%"></div>',
      '<div data-agent-element="centered" style="position: absolute; left: 10px; top: 40%; translate: 0 -50%"></div>',
      '<div data-agent-element="wide" style="position: absolute; left: 10px; right: 20px"></div>',
      '<div data-agent-element="stretched" style="position: absolute; left: 10px; right: 20px; top: 4px; bottom: 8px"></div>',
      '<div data-agent-element="overridden" style="position: absolute; inset: 5px; left: auto"></div>',
      '<div data-agent-element="bottomed" style="position: absolute; bottom: 8px"></div>',
      '<div data-agent-element="plain" style="position: relative"></div>',
    ]);
    const { call } = fixture({ board });
    const report = await call('design.screen.layout', { screenId: 'screen' }) as CanvasLayoutReport;
    expect(entry(report, 'pinned')).toMatchObject({ horizontal: 'center', vertical: 'top' });
    expect(entry(report, 'scaled')).toMatchObject({ horizontal: 'scale', vertical: 'scale' });
    expect(entry(report, 'centered')).toMatchObject({ horizontal: 'left', vertical: 'center' });
    expect(entry(report, 'wide')).toMatchObject({ horizontal: 'stretch', vertical: 'auto' });
    expect(entry(report, 'stretched')).toMatchObject({ horizontal: 'stretch', vertical: 'stretch' });
    expect(entry(report, 'overridden')).toMatchObject({ horizontal: 'right', vertical: 'stretch' });
    expect(entry(report, 'bottomed')).toMatchObject({ horizontal: 'auto', vertical: 'bottom' });
    expect(entry(report, 'plain')).not.toHaveProperty('horizontal');
  });

  it('filters to one handle and reports its own missing-handle error', async () => {
    const { call } = fixture();
    const report = await call('design.screen.layout', { screenId: 'screen', handle: 'stack' }) as CanvasLayoutReport;
    expect(report.handles.map(row => row.handle)).toEqual(['stack']);
    await expect(call('design.screen.layout', { screenId: 'screen', handle: 'absent' }))
      .rejects.toThrow('Details: canvas.layout.handle-not-found');
  });

  it('adds measured boxes only when the host binds a layout port', async () => {
    const measure = vi.fn(async ({ handles }: { handles: readonly string[] }) =>
      handles.map(handle => ({ handle, box: { x: 1, y: 2, width: 3, height: 4 } })));
    const { call } = fixture({ layout: { measure } });
    const report = await call('design.screen.layout', { screenId: 'screen' }) as CanvasLayoutReport;
    expect(measure).toHaveBeenCalledWith({ screenId: 'screen', handles: ['page', 'stack', 'card', 'label'] }, { signal: expect.anything() });
    expect(report.handles.every(row => row.box?.width === 3)).toBe(true);
    const one = await call('design.screen.layout', { screenId: 'screen', handle: 'card' }) as CanvasLayoutReport;
    expect(measure).toHaveBeenLastCalledWith({ screenId: 'screen', handles: ['card'] }, { signal: expect.anything() });
    expect(one.handles[0]?.box).toEqual({ x: 1, y: 2, width: 3, height: 4 });
  });

  it('refuses an adapter result that does not match the requested handles or a real box', async () => {
    const run = async (measure: CanvasLayoutPort['measure']) => {
      const { call } = fixture({ layout: { measure } });
      return call('design.screen.layout', { screenId: 'screen' });
    };
    const box = { x: 0, y: 0, width: 1, height: 1 };
    for (const value of ['nope', [null], ['x'], [[]]]) {
      await expect(run(async () => value as never)).rejects.toThrow('Details: canvas.layout.geometry');
    }
    for (const value of [[{ handle: 7, box }], [{ handle: 'absent', box }], [{ handle: 'page', box }, { handle: 'page', box }]]) {
      await expect(run(async () => value as never)).rejects.toThrow('Details: canvas.layout.handle');
    }
    for (const value of [null, [], { x: Number.NaN, y: 0, width: 1, height: 1 }, 'wide']) {
      await expect(run(async () => [{ handle: 'page', box: value }] as never)).rejects.toThrow('Details: canvas.layout.box');
    }
  });
});

describe('layout allowlist', () => {
  it('accepts Figma-derived positioning, flex and track declarations', async () => {
    const { call, store } = fixture();
    await call('design.screen.patchElement', {
      screenId: 'screen', handle: 'card', expectedRevision: 0,
      style: {
        position: 'absolute', left: '10%', right: 'auto', top: '2rem', bottom: '0',
        inset: '1px 2px 3px 4px', 'inset-block': '5px', 'inset-inline': '6px',
        flex: '1 1 0', 'flex-grow': '2', 'flex-shrink': '0', 'flex-basis': '12px',
        'align-self': 'stretch', 'grid-template-columns': 'repeat(3, 1fr)',
        'grid-template-rows': '120px 1fr', translate: '-50% -50%',
      },
    });
    const style = styleOf((await store.read({ boardId: 'board' }))!.screens[0]!.html, 'card');
    expect(style).toMatchObject({
      position: 'absolute', left: '10%', right: 'auto', top: '2rem', bottom: '0',
      inset: '1px 2px 3px 4px', flex: '1 1 0', 'align-self': 'stretch',
      'grid-template-columns': 'repeat(3, 1fr)', 'grid-template-rows': '120px 1fr', translate: '-50% -50%',
    });
  });

  it('still refuses unsafe values, unknown properties and empty edits', async () => {
    const { call } = fixture();
    const run = (style: Record<string, unknown>) =>
      call('design.screen.patchElement', { screenId: 'screen', handle: 'card', expectedRevision: 0, style });
    await expect(run({ position: 'url(x)' })).rejects.toThrow('Details: canvas.style.value');
    await expect(run({ left: 'expression(alert(1))' })).rejects.toThrow('Details: canvas.style.value');
    await expect(run({ 'grid-template-columns': 'repeat(auto-fill, minmax(100px, 1fr))' })).rejects.toThrow('Details: canvas.style.value');
    await expect(run({ flex: '1 1 0; background: url(x)' })).rejects.toThrow('Details: canvas.style.value');
    await expect(run({ 'align-self': 'stretch !important' })).rejects.toThrow('Details: canvas.style.value');
    await expect(run({ 'unknown-property': 'x' })).rejects.toThrow('Details: canvas.style.property');
    await expect(run({ left: 16 })).rejects.toThrow('Details: canvas.style.type');
    await expect(run({})).rejects.toThrow('Details: canvas.style.empty');
  });
});

describe('inline style parsing', () => {
  it('keeps quoted semicolons and comments attached without dropping priority or empty values', () => {
    expect(parseInlineStyle('color: red; content: "a;b"; /* c;d */ PADDING: 4px !important; empty: ;')).toEqual([
      { property: 'color', value: 'red', important: false },
      { property: 'content', value: '"a;b"', important: false },
      { property: 'padding', value: '4px', important: true },
    ]);
  });
});

describe('constraint geometry', () => {
  const names = { startName: 'left', endName: 'right' } as const;

  it('pins edges in the original declaration order and validates conflicts', () => {
    expect(Object.entries(pinnedEdges('right', 'left', undefined, undefined))).toStrictEqual([
      ['right', '0px'], ['left', 'auto'],
    ]);
    expect(() => pinnedEdges('right', 'left', undefined, '2px')).toThrow('canvas.constraints.conflicting-edge');
    expect(offsetEdges({ ...names })).toStrictEqual({});
    expect(offsetEdges({ ...names, start: '5px', end: '20%' })).toStrictEqual({ left: '5px', right: '20%' });
    expect(offsetEdges({ ...names, start: '5px' })).toStrictEqual({ left: '5px', right: 'auto' });
    expect(Object.entries(offsetEdges({ ...names, end: '20%' }))).toStrictEqual([['right', '20%'], ['left', 'auto']]);
  });

  it('applies mode defaults and checks the constrained side and unit', () => {
    expect(axisEdges({ ...names, mode: 'center', end: '4px' })).toStrictEqual({ left: '50%', right: 'auto' });
    expect(() => axisEdges({ ...names, mode: 'center', start: '4px' })).toThrow('canvas.constraints.center-offset');
    expect(axisEdges({ ...names, mode: 'stretch', end: '4px' })).toStrictEqual({ left: '0px', right: '4px' });
    expect(axisEdges({ ...names, mode: 'scale', start: '5%' })).toStrictEqual({ left: '5%', right: '0%' });
    expect(() => axisEdges({ ...names, mode: 'scale', start: '4px' })).toThrow('canvas.constraints.scale-unit');
    expect(axisEdges({ ...names, mode: 'left' })).toStrictEqual({ left: '0px', right: 'auto' });
    expect(axisEdges({ ...names, mode: 'right', end: '4px' })).toStrictEqual({ right: '4px', left: 'auto' });
  });

  it('retains the prior translation only on an untouched axis', () => {
    expect(axisTranslation(undefined, undefined, undefined, ' 3px -50% ', 1)).toBe('-50%');
    expect(axisTranslation('center', undefined, undefined, '3px 4px', 0)).toBe('-50%');
    expect(axisTranslation(undefined, '3px', undefined, '3px 4px', 1)).toBe('0');
    expect(axisTranslation(undefined, undefined, undefined, '3px', 1)).toBe('0');
  });

  it('reports opposing edges before checking a translation for centering', () => {
    const styles = new Map([['translate', '0 -50%']]);
    expect(reportedAnchor('10%', '30%', styles, 1, 'top', 'bottom')).toBe('scale');
    expect(reportedAnchor('10%', '30px', styles, 1, 'top', 'bottom')).toBe('stretch');
    expect(reportedAnchor('10%', undefined, styles, 1, 'top', 'bottom')).toBe('center');
    expect(reportedAnchor('10%', undefined, styles, 0, 'left', 'right')).toBe('left');
    expect(reportedAnchor(undefined, '30px', styles, 1, 'top', 'bottom')).toBe('bottom');
    expect(reportedAnchor(undefined, undefined, styles, 1, 'top', 'bottom')).toBe('auto');
  });
});
