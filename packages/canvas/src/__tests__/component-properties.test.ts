import { scanHtmlRegions } from '@jini-ai/vibecoding/html/node';
import { describe, expect, it } from 'vitest';
import { createCanvasHtmlPort, createDesignCanvas } from '../index.js';
import { closingBracket, skipNonTag } from '../commands/component-html.js';
import { designFixture } from './design-fixture.js';

function htmlFixture() {
  const fixture = designFixture();
  const canvas = createDesignCanvas({ ...fixture.dependencies, html: createCanvasHtmlPort({ scan: scanHtmlRegions }) });
  const call = (id: string, input: Record<string, unknown>) => fixture.call(id, input, canvas);
  return { ...fixture, canvas, call };
}

const definitionHtml = '<h2 data-prop="title">Default</h2><p data-prop="body">Body</p><span data-prop="badge" hidden>Badge</span>';
const properties = { title: 'text', body: 'text', badge: 'boolean' };

describe('component properties', () => {
  it('keeps instance values across definition updates and materializes them on detach', async () => {
    const { call, store, seed, dependencies } = htmlFixture();
    const card = '<section data-agent-element="card">Old</section>';
    await store.commit({ boardId: seed.id, principal: dependencies.principal, run: { id: 'seed' }, expectedRevision: 0,
      next: { ...seed, revision: 1, screens: [{ ...seed.screens[0]!, html: card }] } });

    await call('design.component.create', {
      componentId: 'card', text: 'Card', html: definitionHtml, properties,
      screenId: 'start', handle: 'card', props: { title: 'Hello <world>', badge: true }, expectedRevision: 1,
    });
    expect((await store.read({ boardId: seed.id }))?.screens[0]?.html).toBe(
      '<section data-agent-element="card"><h2 data-prop="title">Hello &lt;world&gt;</h2><p data-prop="body">Body</p><span data-prop="badge">Badge</span></section>',
    );

    await call('design.component.update', {
      componentId: 'card', text: 'Card v2', expectedRevision: 2,
      html: '<h2 data-prop="title">Changed</h2><p data-prop="body">Changed body</p><span data-prop="badge" hidden>Badge</span>',
    });
    expect((await store.read({ boardId: seed.id }))?.screens[0]?.html).toBe(
      '<section data-agent-element="card"><h2 data-prop="title">Hello &lt;world&gt;</h2><p data-prop="body">Changed body</p><span data-prop="badge">Badge</span></section>',
    );

    await call('design.component.setProps', {
      screenId: 'start', handle: 'card', props: { title: 'Again & again', badge: false }, expectedRevision: 3,
    });
    expect((await store.read({ boardId: seed.id }))?.screens[0]?.html).toBe(
      '<section data-agent-element="card"><h2 data-prop="title">Again &amp; again</h2><p data-prop="body">Changed body</p><span data-prop="badge" hidden>Badge</span></section>',
    );

    await call('design.component.detach', { screenId: 'start', handle: 'card', expectedRevision: 4 });
    const detached = await store.read({ boardId: seed.id });
    expect(detached?.instances).toEqual([]);
    expect(detached?.screens[0]?.html).toContain('data-prop="title">Again &amp; again</h2>');
  });

  it('patches only the supplied instance values and keeps the rest on detach', async () => {
    const { call, store, seed } = htmlFixture();
    const target = { screenId: 'start', handle: 'title' };
    await call('design.component.create', {
      ...target, componentId: 'card', text: 'Card', properties,
      html: '<b data-prop="title">Title</b><em data-prop="body">Body</em><span data-prop="badge" hidden>Badge</span>',
      props: { title: 'Keep me', badge: true }, expectedRevision: 0,
    });
    await call('design.component.setProps', { ...target, props: { body: 'Edited' }, expectedRevision: 1 });
    expect((await store.read({ boardId: seed.id }))?.instances[0]?.props).toEqual({ title: 'Keep me', badge: true, body: 'Edited' });
    await call('design.component.detach', { ...target, expectedRevision: 2 });
    expect((await store.read({ boardId: seed.id }))?.screens[0]?.html).toBe(
      '<h1 data-agent-element="title"><b data-prop="title">Keep me</b><em data-prop="body">Edited</em><span data-prop="badge">Badge</span></h1><!-- keep -->',
    );
  });

  it('rejects removed or retyped declarations used by a linked instance atomically', async () => {
    const { call, store, seed } = htmlFixture();
    const card = { componentId: 'card', text: 'Card' };
    await call('design.component.create', {
      ...card, html: definitionHtml, properties, screenId: 'start', handle: 'title', props: { badge: false }, expectedRevision: 0,
    });
    const before = await store.read({ boardId: seed.id });
    await expect(call('design.component.update', {
      ...card, properties: { ...properties, badge: 'text' }, expectedRevision: 1,
    })).rejects.toThrow('property-value');
    await expect(call('design.component.update', {
      ...card, html: '<b>Plain</b>', properties: {}, expectedRevision: 1,
    })).rejects.toThrow('unknown-property');
    expect(await store.read({ boardId: seed.id })).toEqual(before);
  });

  it.each(['hotspot', 'instance'])('protects a descendant with a %s reference during replacement', async reference => {
    const { call, store, seed } = htmlFixture();
    const card = { componentId: 'card', text: 'Card' };
    const child = { screenId: 'start', handle: 'child', expectedRevision: 1 };
    await call('design.component.create', {
      ...card, html: '<span data-agent-element="child">Child</span>', screenId: 'start', handle: 'title', expectedRevision: 0,
    });
    if (reference === 'hotspot') {
      await call('design.flow.link', { ...child, hotspotId: 'open', action: 'navigate', targetId: 'detail' });
    } else {
      await call('design.component.create', { ...child, componentId: 'label', text: 'Child' });
    }
    const before = await store.read({ boardId: seed.id });
    await expect(call('design.component.update', { ...card, html: '<b>Gone</b>', expectedRevision: 2 }))
      .rejects.toThrow('referenced-handle');
    expect(await store.read({ boardId: seed.id })).toEqual(before);
    const html = '<b data-agent-element="child">Child</b>';
    await call('design.component.update', { ...card, html, expectedRevision: 2 });
    expect((await store.read({ boardId: seed.id }))?.screens[0]?.html).toContain(html);
  });

  it('refuses component HTML that injects an element handle already on the screen', async () => {
    const { call } = htmlFixture();
    await expect(call('design.component.create', {
      componentId: 'nested', text: 'Nested', html: '<span data-agent-element="title">Nested</span>',
      screenId: 'start', handle: 'title', expectedRevision: 0,
    })).rejects.toThrow('handle-collision');
    await expect(call('design.component.create', {
      componentId: 'repeated', text: 'Repeated',
      html: '<span data-agent-element="extra">a</span><b data-agent-element="extra">b</b>',
      screenId: 'start', handle: 'title', expectedRevision: 0,
    })).rejects.toThrow('duplicate-handle');
  });

  it('allows a nested element handle that does not collide with the screen', async () => {
    const { call, store, seed } = htmlFixture();
    await call('design.component.create', {
      componentId: 'nested', text: 'Nested', html: '<span data-agent-element="badge">Nested</span>',
      screenId: 'start', handle: 'title', expectedRevision: 0,
    });
    const saved = await store.read({ boardId: seed.id });
    expect(saved?.screens[0]?.html).toContain('<span data-agent-element="badge">Nested</span>');
    expect(saved?.instances).toHaveLength(1);
  });

  it('rejects slots and declarations that do not agree', async () => {
    const { call } = htmlFixture();
    await expect(call('design.component.create', {
      componentId: 'a', text: 'A', html: '<h2 data-prop="title">x</h2>', expectedRevision: 0,
    })).rejects.toThrow('undeclared-property');
    await expect(call('design.component.create', {
      componentId: 'b', text: 'B', properties: { title: 'text' }, expectedRevision: 0,
    })).rejects.toThrow('properties-without-html');
    await expect(call('design.component.create', {
      componentId: 'c', text: 'C', html: '<h2 data-prop="title">x</h2>', properties: { title: 'text', unused: 'boolean' }, expectedRevision: 0,
    })).rejects.toThrow('unused-property');
    await expect(call('design.component.create', {
      componentId: 'd', text: 'D', html: '<input data-prop="label">', properties: { label: 'text' }, expectedRevision: 0,
    })).rejects.toThrow('text-property-void');
    await expect(call('design.component.create', {
      componentId: 'e', text: 'E', html: '<div data-prop="outer"><b data-prop="inner">x</b></div>',
      properties: { outer: 'text', inner: 'text' }, expectedRevision: 0,
    })).rejects.toThrow('nested-property');
    await expect(call('design.component.create', {
      componentId: 'f', text: 'F', html: '<h2 data-prop="title">a</h2><h2 data-prop="title">b</h2>',
      properties: { title: 'text' }, expectedRevision: 0,
    })).rejects.toThrow('duplicate-property');
    await expect(call('design.component.create', {
      componentId: 'g', text: 'G', html: '<h2 data-prop="title">open', properties: { title: 'text' }, expectedRevision: 0,
    })).rejects.toThrow('unclosed-property');
    await expect(call('design.component.create', {
      componentId: 'h', text: 'H', html: '<p data-prop="">x</p>', properties: { title: 'text' }, expectedRevision: 0,
    })).rejects.toThrow('empty-property');
    await expect(call('design.component.create', {
      componentId: 'i', text: 'I', html: '<p data-prop="title" data-prop="body">x</p>', properties: { title: 'text', body: 'text' }, expectedRevision: 0,
    })).rejects.toThrow('duplicate-property-attribute');
    await expect(call('design.component.create', {
      componentId: 'j', text: 'J', html: '<div><p data-prop="title">x</div>', properties: { title: 'text' }, expectedRevision: 0,
    })).rejects.toThrow('misnested-property');
  });

  it('toggles a boolean slot on a void element and keeps authored defaults without a value', async () => {
    const { call, store, seed } = htmlFixture();
    await call('design.component.create', {
      componentId: 'toggle', text: 'Toggle', html: '<input data-prop="disabled"><em data-prop="note">Note</em>',
      properties: { disabled: 'boolean', note: 'text' }, screenId: 'start', handle: 'title',
      props: { disabled: false }, expectedRevision: 0,
    });
    expect((await store.read({ boardId: seed.id }))?.screens[0]?.html)
      .toContain('<input data-prop="disabled" hidden><em data-prop="note">Note</em>');
  });

  it('refuses property maps that are not objects', async () => {
    const { call } = htmlFixture();
    await expect(call('design.component.create', {
      componentId: 'x', text: 'X', html: '<p data-prop="a">a</p>', properties: 'text', expectedRevision: 0,
    })).rejects.toThrow('properties-object');
    await call('design.component.create', {
      componentId: 'y', text: 'Y', html: '<p data-prop="a">a</p>', properties: { a: 'text' }, expectedRevision: 0,
    });
    await call('design.component.bind', { componentId: 'y', screenId: 'start', handle: 'title', expectedRevision: 1 });
    await expect(call('design.component.setProps', { screenId: 'start', handle: 'title', expectedRevision: 2 }))
      .rejects.toThrow('props-object');
    await expect(call('design.component.setProps', { screenId: 'start', handle: 'title', props: 'x', expectedRevision: 2 }))
      .rejects.toThrow('props-object');
  });

  it('validates instance property names and types on every explicit write', async () => {
    const { call } = htmlFixture();
    await call('design.component.create', {
      componentId: 'card', text: 'Card', html: definitionHtml, properties, expectedRevision: 0,
    });
    await expect(call('design.component.bind', {
      componentId: 'card', screenId: 'start', handle: 'title', props: { missing: 'x' }, expectedRevision: 1,
    })).rejects.toThrow('unknown-property');
    await expect(call('design.component.bind', {
      componentId: 'card', screenId: 'start', handle: 'title', props: { title: true }, expectedRevision: 1,
    })).rejects.toThrow('property-value');
    await expect(call('design.component.create', {
      componentId: 'plain', text: 'Plain', screenId: 'start', handle: 'title', props: { title: 'x' }, expectedRevision: 1,
    })).rejects.toThrow('unknown-property');
  });
});

it('skips non-tag markup while retaining tag offsets', () => {
  expect(skipNonTag('a< b', 1)).toBe(2);
  expect(skipNonTag('a<!-- > --><p>', 1)).toBe(11);
  expect(skipNonTag('<!doctype html>', 0)).toBe(15);
  expect(skipNonTag('<?xml>', 0)).toBe(6);
  expect(skipNonTag('<!-- >', 0)).toBe(-1);
  expect(skipNonTag('<!doctype', 0)).toBe(-1);
  expect(skipNonTag('a<p>', 1)).toBe(1);
});

it('finds the first unquoted closing bracket', () => {
  const opening = `x<p title=">" data-label='>'>`;
  expect(closingBracket(opening, 1)).toBe(opening.length - 1);
  expect(closingBracket('<p title=">', 0)).toBe(-1);
});
