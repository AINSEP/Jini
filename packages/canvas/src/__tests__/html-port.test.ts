import { describe, expect, it } from 'vitest';
import { scanHtmlRegions } from '@jini-ai/vibecoding/html/node';
import { createCanvasHtmlPort, createDesignCanvas } from '../index.js';
import { inspectionMetadata } from '../html-source-port.js';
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
    expect(() => port.elements({ html: '<td data-agent-element="x">lost</td>' })).toThrow();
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

it('retains known inspection fields independently of editable ranges', () => {
  expect(inspectionMetadata('script', { title: 'source' }, 0)).toStrictEqual({
    tag: 'script', attributes: { title: 'source' }, innerEnd: 0,
  });
  expect(inspectionMetadata('div', undefined, -1)).toStrictEqual({ tag: 'div' });
});
