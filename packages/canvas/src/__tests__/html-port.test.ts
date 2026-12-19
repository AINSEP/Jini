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
