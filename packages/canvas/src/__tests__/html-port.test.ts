import { createToolRegistry } from '@jini-ai/core';
import { createToolExecutor } from '@jini-ai/daemon';
import type { CanvasMeasurePort, DesignCommandInput } from '../index.js';
import { createMemoryCanvasStore } from '../test-support/memory-store.js';
import { describe, expect, it } from 'vitest';
import { scanHtmlRegions } from '@jini-ai/vibecoding/html/node';
import { createCanvasHtmlPort, createDesignCanvas } from '../index.js';
import { designFixture } from './design-fixture.js';

describe('HTML composition', () => {
  it('splices an exact parse range and preserves neighbors, quoted attributes and CSS declarations', async () => {
    const fixture = designFixture();
    const { seed, dependencies } = fixture;
    const original = '<h1 title="contains style=ignored" data-agent-element="title" style=margin:0>Welcome</h1><!-- keep -->';
    const board = { ...seed, screens: [{ ...seed.screens[0]!, html: original }] };
    await fixture.store.commit({ boardId: seed.id, principal: dependencies.principal, run: { id: 'seed' }, expectedRevision: 0, next: { ...board, revision: 1 } });
    const canvas = createDesignCanvas({ ...dependencies, html: createCanvasHtmlPort({ scan: scanHtmlRegions }) });
    await fixture.call('design.screen.patchElement', { screenId: 'start', handle: 'title', text: '<new>', style: { gap: '8px' }, expectedRevision: 1 }, canvas);
    expect((await fixture.store.read({ boardId: seed.id }))?.screens[0]?.html).toBe(
      '<h1 title="contains style=ignored" data-agent-element="title" style="margin:0;gap:8px">&lt;new&gt;</h1><!-- keep -->',
    );
  });

  it('refuses parser-dropped handles and does not offer text edits for raw source or children', () => {
    const port = createCanvasHtmlPort({ scan: scanHtmlRegions });
    expect(() => port.elements({ html: '<td data-agent-element="x">lost</td>' })).toThrow(expect.objectContaining({
      code: 'canvas.document.unsafe',
      message: 'Some published element handles do not have safe source boundaries. Details: canvas.document.unsafe',
    }));
    expect(port.elements({ html: '<script data-agent-element="x">hello</script><div data-agent-element="y"><span>child</span></div>' }))
      .toEqual([expect.not.objectContaining({ text: expect.anything() }), expect.not.objectContaining({ text: expect.anything() })]);
  });

  it('exposes the exact inner range only for safe, explicitly closed regions', () => {
    const port = createCanvasHtmlPort({ scan: scanHtmlRegions });
    const opening = '<div data-agent-element="x">';
    const html = `${opening}<span>child</span></div>`;
    expect(port.elements({ html })[0]).toMatchObject({ inner: { start: opening.length, end: html.length - '</div>'.length } });
    expect(port.elements({ html: '<script data-agent-element="raw">code</script>' })[0]).not.toHaveProperty('inner');
    expect(port.elements({ html: '<div data-agent-element="y">open' })[0]).not.toHaveProperty('inner');
  });
});


it('replaces a targeted important declaration without moving or damaging neighboring CSS', async () => {
  const { seed, store, dependencies, call } = designFixture();
  const screen = seed.screens[0]!;
  const html = `<h1 data-agent-element="title" style='color: red; /* keep */ PADDING: 4px !important; content: "a;b"; padding:2px'>Title</h1>`;
  await store.commit({ boardId: seed.id, principal: dependencies.principal, run: { id: 'seed' }, expectedRevision: 0,
    next: { ...seed, revision: 1, screens: [{ ...screen, html }] } });
  const canvas = createDesignCanvas({ ...dependencies, html: createCanvasHtmlPort({ scan: scanHtmlRegions }) });
  await call('design.screen.patchElement', { screenId: 'start', handle: 'title', style: { padding: '12px' }, expectedRevision: 1 }, canvas);
  const saved = (await store.read({ boardId: seed.id }))?.screens[0]?.html;
  expect(saved).toBe('<h1 data-agent-element="title" style="color: red; /* keep */ PADDING: 12px !important; content: &quot;a;b&quot;; padding:12px">Title</h1>');
});

describe('source analysis', () => {
  it('projects real parser ancestry, decoded text and attributes, and original offsets', async () => {
    const { createSourceAnalysis } = await import('../adapters/parse5/index.js');
    const html = '<ul><li data-agent-element="a&amp;b" title="a > b">A &amp; B<ul><li>Nested</li></ul> after<li><input disabled value="&lt;"></li></ul>';
    const result = createSourceAnalysis()({ html });
    expect(result.nodes.map(({ tag, parent, directText }) => [tag, parent, directText])).toEqual([
      ['ul', null, ''], ['li', 0, 'A & B after'], ['ul', 1, ''], ['li', 2, 'Nested'],
      ['li', 0, ''], ['input', 4, ''],
    ]);
    const item = result.nodes[1]!;
    expect(item).toMatchObject({ handle: 'a&b', namespace: 'http://www.w3.org/1999/xhtml' });
    expect(html.slice(item.opening!.start, item.opening!.end)).toBe('<li data-agent-element="a&amp;b" title="a > b">');
    expect(item.attributes.map(({ name, value, range }) => [name, value, html.slice(range!.start, range!.end)])).toEqual([
      ['data-agent-element', 'a&b', 'data-agent-element="a&amp;b"'], ['title', 'a > b', 'title="a > b"'],
    ]);
    const nested = result.nodes[3]!;
    expect(html.slice(nested.inner!.start, nested.inner!.end)).toBe('Nested');
    expect(html.slice(nested.outer!.start, nested.outer!.end)).toBe('<li>Nested</li>');
    const input = result.nodes[5]!;
    expect(input.attributes.map(({ name, value, range }) => [name, value, html.slice(range!.start, range!.end)])).toEqual([
      ['disabled', '', 'disabled'], ['value', '<', 'value="&lt;"'],
    ]);
    expect(input).not.toHaveProperty('inner');
    expect(html.slice(input.outer!.start, input.outer!.end)).toBe('<input disabled value="&lt;">');
  });

  it('uses the requested context and exposes recovery without giving it inner ranges', async () => {
    const { createSourceAnalysis } = await import('../adapters/parse5/index.js');
    const analyze = createSourceAnalysis();
    const table = analyze({ html: '<tr><td>cell</td></tr>', contextTag: 'table' });
    expect(table.nodes.map(({ tag, parent, recovered }) => [tag, parent, recovered])).toEqual([
      ['tbody', null, true], ['tr', 0, false], ['td', 1, false],
    ]);
    expect(table.nodes[0]).not.toHaveProperty('inner');
    expect(table.nodes[0]).not.toHaveProperty('outer');

    const result = analyze({ html: '<p>implicit<div>div</div><script>raw</script><textarea>&amp;</textarea><div/>open' });
    expect(result.nodes.filter(node => !node.inner).map(node => [node.tag, node.recovered, node.raw])).toEqual([
      ['p', true, false], ['script', false, true], ['textarea', false, true], ['div', true, false],
    ]);
    expect(result.nodes[3]?.directText).toBe('&');
    expect(result.problems).toContainEqual(expect.objectContaining({
      code: 'canvas.source.non-void-html-element-start-tag-with-trailing-solidus',
    }));
  });

  it('only retains writable inner offsets confirmed by both the source analysis and scan', async () => {
    const { createSourceAnalysis } = await import('../adapters/parse5/index.js');
    const analyze = createSourceAnalysis();
    const scan = scanHtmlRegions;
    const html = '<section data-agent-element="kept">text</section><textarea data-agent-element="raw">hello</textarea>';
    const bound = createCanvasHtmlPort({ scan, analyze });
    expect(bound.analyze?.({ html })).toEqual(analyze({ html }));
    const [section, raw] = bound.elements({ html });
    expect(section?.inner).toEqual({ start: 35, end: 39 });
    expect(raw).not.toHaveProperty('inner');
    expect(raw).not.toHaveProperty('text');

    const disagreeing = createCanvasHtmlPort({ scan, analyze: input => {
      const result = analyze(input);
      return { ...result, nodes: result.nodes.map(node => ({ ...node, handle: 'different' })) };
    } });
    expect(disagreeing.elements({ html })[0]).not.toHaveProperty('inner');
    expect(disagreeing.elements({ html })[0]).not.toHaveProperty('text');
    expect(bound.elements({ html: '<p data-agent-element="x">implicit<div>block</div>' })[0]).not.toHaveProperty('inner');
  });
});

it('excludes relocated and cloned elements from source inner ranges', async () => {
  const { createSourceAnalysis } = await import('../adapters/parse5/index.js');
  const analyze = createSourceAnalysis();
  const html = '<table><div data-agent-element="moved">Moved</div><tr><td>x</td></tr></table>';
  const table = analyze({ html });
  expect(table.nodes.slice(0, 2).map(({ tag, parent, recovered }) => [tag, parent, recovered])).toEqual([
    ['div', null, true], ['table', null, true],
  ]);
  expect(table.nodes[0]).not.toHaveProperty('inner');
  expect(table.nodes[1]).not.toHaveProperty('inner');

  const formatting = analyze({ html: '<p><b data-agent-element="cloned">one</p><p>two</b></p>' });
  const clones = formatting.nodes.filter(node => node.handle === 'cloned');
  expect(clones.map(({ recovered, directText }) => [recovered, directText])).toEqual([[true, 'one'], [true, 'two']]);
  expect(clones.every(node => node.inner === undefined)).toBe(true);
});

it('reports duplicate attributes and distinguishes foreign content from ordinary HTML', async () => {
  const { createSourceAnalysis } = await import('../adapters/parse5/index.js');
  const html = '<div title="first" title="second">text</div><svg viewBox="0 0 1 1"><use xlink:href="#ref" /></svg>';
  const { nodes, problems } = createSourceAnalysis()({ html });
  expect(nodes[0]?.attributes).toEqual([{ name: 'title', value: 'first', range: { start: 5, end: 18 } }]);
  expect(nodes[0]).not.toHaveProperty('inner');
  expect(problems).toContainEqual(expect.objectContaining({ code: 'canvas.source.duplicate-attribute' }));
  const svg = nodes[1]!;
  expect(svg).toMatchObject({ namespace: 'http://www.w3.org/2000/svg', recovered: false });
  expect(svg.attributes[0]?.name).toBe('viewBox');
  expect(svg).not.toHaveProperty('inner');
  const link = nodes[2]!.attributes[0]!;
  expect(link).toMatchObject({ name: 'href', prefix: 'xlink', namespace: 'http://www.w3.org/1999/xlink', value: '#ref' });
  expect(html.slice(link.range!.start, link.range!.end)).toBe('xlink:href="#ref"');
  const use = nodes[2]!;
  expect(html.slice(use.outer!.start, use.outer!.end)).toBe('<use xlink:href="#ref" />');
  const slashValue = createSourceAnalysis()({ html: '<svg><path id=x/>' }).nodes[1]!;
  expect(slashValue).toMatchObject({ tag: 'path', recovered: true, attributes: [{ name: 'id', value: 'x/' }] });
  expect(slashValue).not.toHaveProperty('outer');
});

async function inspectFixture({ scanOnly = false, deny = false, source, measure }: {
  scanOnly?: boolean; deny?: boolean; source?: string; measure?: CanvasMeasurePort;
} = {}) {
  const { createSourceAnalysis } = await import('../adapters/parse5/index.js');
  const { seed, dependencies } = designFixture();
  const html = source ?? `<main data-agent-element="outer"><article data-agent-element="middle"><div><button data-agent-element="target" style='content: &quot;a;b var(--Fake)&quot;; --Size: 8px; WIDTH: 8px ! /* keep */ important; padding: 8px; opacity: 0; margin: var(--Size, var(/* note */ --size, var(--unknown))); height: myvar(--Fake); top: v/**/ar(--Fake); color: red /* var(--Fake) */; width: 4px; border-width: 0'>Button</button></div></article></main>`;
  const board = {
    ...seed, revision: 7, screens: [{ ...seed.screens[0]!, html }],
    instances: [{ screenId: 'start', handle: 'target', componentId: 'button', props: { shown: false, title: '' } }],
    tokens: [
      { name: '--Size', type: 'length', value: '8px' }, { name: '--size', type: 'length', value: '8px' },
      { name: '--zero-number', type: 'number', value: '0' },
    ] as const,
  };
  const store = createMemoryCanvasStore({ boards: [board] });
  const port = createCanvasHtmlPort({ scan: scanHtmlRegions, ...(scanOnly ? {} : { analyze: createSourceAnalysis() }) });
  const canvas = createDesignCanvas({ store, html: port, ...(measure ? { measure } : {}), policy: { authorize: () => deny ? 'deny' : 'allow' } });
  const registry = createToolRegistry({});
  canvas.register({ registry });
  const executor = createToolExecutor({ registry });
  const toolId = 'design.screen.inspect';
  const input: DesignCommandInput<typeof toolId> = { boardId: 'demo', screenId: 'start', handle: 'target' };
  const execute = (overrides: Record<string, unknown> = {}) => executor.execute({
    principal: dependencies.principal, run: { id: 'inspect' }, toolId, input: { ...input, ...overrides },
  });
  const registration = canvas.registrations.find(row => row.descriptor.id === toolId);
  const invoke = (overrides: Record<string, unknown>) => registration!.handler({
    principal: dependencies.principal, run: { id: 'inspect' }, executionId: 'inspect',
    signal: new AbortController().signal, input: { ...input, ...overrides },
  });
  return { board, store, execute, invoke, descriptor: registration?.descriptor };
}

describe('screen inspection through ToolExecutor', () => {
  it('returns ordered authored declarations, exact references, typed ties, ancestry and explicit props without writing', async () => {
    const { board, store, execute, descriptor } = await inspectFixture();
    expect(descriptor).toMatchObject({ readOnly: true, sideEffects: 'none', inputSchema: {
      required: ['boardId', 'screenId', 'handle'], additionalProperties: false,
      properties: { handle: { minLength: 1, maxLength: 300, pattern: '^[^\\u0000-\\u001f\\u007f]+$' } },
    } });
    const declarations = [
      ['content', '"a;b var(--Fake)"'], ['--Size', '8px'], ['width', '8px /* keep */', true], ['padding', '8px'],
      ['opacity', '0'], ['margin', 'var(--Size, var(/* note */ --size, var(--unknown)))'],
      ['height', 'myvar(--Fake)'], ['top', 'v/**/ar(--Fake)'], ['color', 'red /* var(--Fake) */'], ['width', '4px'], ['border-width', '0'],
    ].map(([property, value, important]) => ({ property, value, important: important ?? false }));
    const result = await execute();
    expect(result.status).toBe('completed');
    expect(result.output).toEqual({
      revision: 7, screenId: 'start', handle: 'target', ancestors: ['outer', 'middle'], ancestryComplete: true, measurementCoverage: 'unbound',
      declarations, instance: board.instances[0],
      references: [{ property: 'margin', name: '--Size', value: '8px' }, { property: 'margin', name: '--size', value: '8px' },
        { property: 'margin', name: '--unknown' }],
      matches: [
        ...['width', 'padding'].flatMap(property => board.tokens.slice(0, 2).map(token => ({ property, ...token }))),
        { property: 'opacity', ...board.tokens[2] },
      ],
    });
    expect(await store.read({ boardId: board.id })).toEqual(board);
    expect(await store.checkpoints({ boardId: board.id })).toEqual([]);
  });

  it('continues to inspect scan-only hosts with explicitly incomplete ancestry', async () => {
    const { execute } = await inspectFixture({ scanOnly: true });
    expect(await execute()).toMatchObject({ status: 'completed', output: {
      ancestors: ['outer', 'middle'], ancestryComplete: false,
      declarations: expect.arrayContaining([{ property: 'content', value: '"a;b var(--Fake)"', important: false }]),
    } });
  });

  it.each([
    [{ handle: 5 }, 'canvas.input.field', 'bounded text for handle'],
    [{ handle: 'x'.repeat(301) }, 'canvas.input.field', '1–300 characters'],
    [{ handle: 'absent' }, 'canvas.handle.missing', 'Screen start has no handle absent'],
  ])('reports coded input failures for %j', async (overrides, code, message) => {
    const { execute, board, store } = await inspectFixture();
    const result = await execute(overrides);
    expect(result.status).toBe('failed');
    expect(result.error).toContain(message);
    expect(result.error?.split(' Details: ').at(-1)).toBe(code);
    expect(await store.read({ boardId: board.id })).toEqual(board);
    expect(await store.checkpoints({ boardId: board.id })).toEqual([]);
  });

  it('rejects extra fields at the executor and preserves the coded runtime guard', async () => {
    const { execute, invoke, board, store } = await inspectFixture();
    expect(await execute({ extra: true })).toMatchObject({
      status: 'failed', errorKind: 'validation',
      error: "Unknown input 'extra'. Declared inputs: boardId (required), screenId (required), handle (required). Resend with the declared name.",
    });
    await expect(invoke({ extra: true })).rejects.toMatchObject({
      code: 'canvas.input.field',
      message: 'Unexpected field in the canvas command. extra must be a declared field. Details: canvas.input.field',
    });
    expect(await store.read({ boardId: board.id })).toEqual(board);
    expect(await store.checkpoints({ boardId: board.id })).toEqual([]);
  });

  it('uses the recovered tree for nested list ancestry and accepts the maximum identifier length', async () => {
    const handle = 'x'.repeat(300);
    const source = '<ul data-agent-element="outer"><li data-agent-element="middle"><ul><li data-agent-element="' + handle
      + '">nested</ul><li>peer</ul>';
    const { execute } = await inspectFixture({ source });
    expect(await execute({ handle })).toMatchObject({ status: 'completed', output: {
      handle, ancestors: ['outer', 'middle'], ancestryComplete: true, declarations: [], references: [], matches: [],
    } });
  });

  it('rejects ambiguous element handles in the parsed tree', async () => {
    const source = '<div data-agent-element="target"></div><span data-agent-element="target"></span>';
    const { execute } = await inspectFixture({ source });
    expect(await execute()).toMatchObject({ status: 'failed',
      error: 'Handle target occurs twice or more on start. Details: canvas.handle.duplicate',
    });
  });

  const row = { handle: 'target', box: { x: 0, y: 400, width: 32, height: 18 }, styles: { color: 'rgb(0, 0, 0)' } };

  it.each([
    [[], 'row count'],
    [[row, row], 'row count'],
    [[{ ...row, box: { ...row.box, width: -1 } }], 'box'],
  ])('rejects malformed measurement rows %# without writing', async (rows, field) => {
    const { invoke, store, board } = await inspectFixture({ measure: { measure: async () => rows } });
    await expect(invoke({})).rejects.toMatchObject({
      code: 'canvas.port.invalid', message: `measure returned invalid ${field}. Details: canvas.port.invalid`,
    });
    expect(await store.read({ boardId: board.id })).toEqual(board);
    expect(await store.checkpoints({ boardId: board.id })).toEqual([]);
  });

  it('returns computed data only if the measured board is still current', async () => {
    let advance = async (): Promise<void> => {};
    const { board, store, execute } = await inspectFixture({
      measure: { async measure(request) {
        expect(request).toMatchObject({ board: { id: 'demo', revision: 7 }, principal: { id: 'owner' }, screenId: 'start', handles: ['target'] });
        await advance();
        return [row];
      } },
    });
    expect(await execute()).toMatchObject({ status: 'completed', output: { revision: 7, measurementCoverage: 'computed', computed: row } });
    expect(await store.checkpoints({ boardId: board.id })).toEqual([]);
    advance = async () => {
      expect(await store.commit({ boardId: board.id, expectedRevision: board.revision, next: { ...board, revision: 8 },
        principal: { id: 'owner' }, run: { id: 'concurrent-edit' } })).toBe(true);
    };
    const stale = await execute();
    expect(stale.status).toBe('failed');
    expect(stale.error).toContain('Board demo changed. Read its revision again. Details: canvas.revision.stale');
  });

  it('denies inspection through the host policy without writing the board', async () => {
    const { execute, board, store } = await inspectFixture({ deny: true });
    expect((await execute()).status).toBe('denied');
    expect(await store.read({ boardId: board.id })).toEqual(board);
    expect(await store.checkpoints({ boardId: board.id })).toEqual([]);
  });
});
