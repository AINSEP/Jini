import { scanHtmlRegions } from '@jini-ai/vibecoding/html/node';
import { describe, expect, it } from 'vitest';
import { createCanvasHtmlPort, createDesignCanvas } from '../index.js';
import { bindCanvasDesignCommands } from '../design-commands.js';
import { createSourceAnalysis } from '../adapters/parse5/index.js';
import { CanvasInputError } from '../commands/input.js';
import { designFixture } from './design-fixture.js';

function htmlFixture({ withAnalysis = true } = {}) {
  const fixture = designFixture();
  const canvas = createDesignCanvas({ ...fixture.dependencies, html: createCanvasHtmlPort({ scan: scanHtmlRegions, ...(withAnalysis && { analyze: createSourceAnalysis() }) }) });
  const call = (id: string, input: Record<string, unknown>) => fixture.call(id, input, canvas);
  return { ...fixture, canvas, call };
}

const definitionHtml = '<h2 data-prop="title">Default</h2><p data-prop="body">Body</p><span data-prop="badge" hidden>Badge</span>';
const properties = { title: 'text', body: 'text', badge: 'boolean' };

describe('component properties', () => {
  it('updates swap dependents together and rolls back invalid swaps and target upgrades', async () => {
    const { call, store, seed, dependencies } = htmlFixture();
    const card = '<section data-agent-element="card">Old</section>';
    await store.commit({ boardId: seed.id, principal: dependencies.principal, run: { id: 'seed' }, expectedRevision: 0,
      next: { ...seed, revision: 1, screens: seed.screens.map(screen => ({ ...screen, html: card })) } });

    await call('design.component.create', { componentId: 'label', text: '1 < 2', expectedRevision: 1 });
    const slot = { html: '<span data-prop="label">Default</span>', properties: { label: 'swap' } };
    await call('design.component.create', {
      componentId: 'card', text: 'Card', ...slot, expectedRevision: 2, screenId: 'start', handle: 'card', props: { label: 'label' },
    });
    await call('design.component.bind', {
      componentId: 'card', expectedRevision: 3, screenId: 'detail', handle: 'card', props: { label: 'label' },
    });
    const read = () => store.read({ boardId: seed.id });
    const screenHtml = (content: string) => card.replace('Old', slot.html.replace('Default', content));
    expect((await read())?.screens.map(screen => screen.html)).toEqual([screenHtml('1 &lt; 2'), screenHtml('1 &lt; 2')]);

    await call('design.component.update', { componentId: 'label', text: '2 < 3', expectedRevision: 4 });
    const before = await read();
    expect(before?.revision).toBe(5);
    expect(before?.screens.map(screen => screen.html)).toEqual([screenHtml('2 &lt; 3'), screenHtml('2 &lt; 3')]);
    const error = { code: 'canvas.component.swap', message: 'Choose a different, handle-free component without swaps for label. Details: canvas.component.swap' };
    await expect(call('design.component.update', { componentId: 'label', text: 'Invalid',
      html: '<b data-agent-element="nested">Nested</b>', expectedRevision: 5 })).rejects.toMatchObject(error);
    await expect(call('design.component.update', { componentId: 'label', text: 'Chain', ...slot, expectedRevision: 5 })).rejects.toMatchObject(error);
    for (const label of ['card', 'missing']) {
      await expect(call('design.component.setProps', { screenId: 'start', handle: 'card', props: { label }, expectedRevision: 5 }))
        .rejects.toMatchObject(error);
    }
    expect(await read()).toEqual(before);

    await call('design.component.update', { componentId: 'label', text: 'Rich',
      html: '<b data-prop="title">Base</b>', properties: { title: 'text' }, expectedRevision: 5 });
    await call('design.component.resetProps', { screenId: 'start', handle: 'card', names: ['label'], expectedRevision: 6 });
    expect((await read())?.screens.map(screen => screen.html)).toEqual([screenHtml('Default'), screenHtml('<b data-prop="title">Base</b>')]);
  });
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

    await call('design.component.resetProps', { screenId: 'start', handle: 'card', names: ['badge'], expectedRevision: 4 });
    expect((await store.read({ boardId: seed.id }))?.instances[0]?.props).toEqual({ title: 'Again & again' });
    await call('design.component.detach', { screenId: 'start', handle: 'card', expectedRevision: 5 });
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
    const { call, store, seed, dependencies } = htmlFixture();
    // A heading cannot contain another heading in HTML. Use a valid rich instance root.
    await store.commit({ boardId: seed.id, principal: dependencies.principal, run: { id: 'seed' }, expectedRevision: 0,
      next: { ...seed, revision: 1, screens: [{ ...seed.screens[0]!, html: '<section data-agent-element="title">Old</section>' }] } });
    const card = { componentId: 'card', text: 'Card' };
    await call('design.component.create', {
      ...card, html: definitionHtml, properties, screenId: 'start', handle: 'title', props: { badge: false }, expectedRevision: 1,
    });
    const before = await store.read({ boardId: seed.id });
    await expect(call('design.component.update', {
      ...card, properties: { ...properties, badge: 'text' }, expectedRevision: 2,
    })).rejects.toThrow('property-value');
    await expect(call('design.component.update', {
      ...card, html: '<b>Plain</b>', properties: {}, expectedRevision: 2,
    })).rejects.toThrow('unknown-property');
    expect(await store.read({ boardId: seed.id })).toEqual(before);
  });

  it('protects a referenced hotspot and rejects nested bindings', async () => {
    const { call, store, seed } = htmlFixture();
    const card = { componentId: 'card', text: 'Card' };
    const child = { screenId: 'start', handle: 'child', expectedRevision: 1 };
    await call('design.component.create', {
      ...card, html: '<span data-agent-element="child">Child</span>', screenId: 'start', handle: 'title', expectedRevision: 0,
    });
    await expect(call('design.component.create', { ...child, componentId: 'label', text: 'Child' }))
      .rejects.toMatchObject({ code: 'canvas.component.owned' });
    await call('design.flow.link', { ...child, hotspotId: 'open', action: 'navigate', targetId: 'detail' });
    const before = await store.read({ boardId: seed.id });
    await expect(call('design.component.update', { ...card, html: '<b>Gone</b>', expectedRevision: 2 }))
      .rejects.toThrow('referenced-handle');
    expect(await store.read({ boardId: seed.id })).toEqual(before);
    await expect(call('design.component.update', { ...card, html: '</h1><b data-agent-element="child">Child</b>', expectedRevision: 2 }))
      .rejects.toMatchObject({ code: 'canvas.component.context' });
    expect(await store.read({ boardId: seed.id })).toEqual(before);
    const html = '<b data-agent-element="child">Child</b>';
    await call('design.component.update', { ...card, html, expectedRevision: 2 });
    const saved = await store.read({ boardId: seed.id });
    expect(saved?.screens[0]?.html).toContain(html);
    expect(saved?.hotspots).toEqual(before?.hotspots);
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
    const { call, store, seed, dependencies } = htmlFixture();
    const source = seed.screens[0]!.html + '<section data-agent-element="other">Other</section>';
    await store.commit({ boardId: seed.id, principal: dependencies.principal, run: { id: 'seed' }, expectedRevision: 0,
      next: { ...seed, revision: 1, screens: [{ ...seed.screens[0]!, html: source }] } });
    await call('design.component.create', {
      componentId: 'nested', text: 'Nested', html: '<span data-agent-element="badge">Nested</span>',
      screenId: 'start', handle: 'title', expectedRevision: 1,
    });
    const saved = await store.read({ boardId: seed.id });
    expect(saved?.screens[0]?.html).toContain('<span data-agent-element="badge">Nested</span>');
    expect(saved?.instances).toHaveLength(1);
    const second = { componentId: 'nested', screenId: 'start', handle: 'other', expectedRevision: 2 };
    await expect(call('design.component.bind', { ...second, override: 'Ignored' }))
      .rejects.toMatchObject({ code: 'canvas.component.override', message: 'HTML component nested cannot use a text override. Details: canvas.component.override' });
    await expect(call('design.component.bind', second)).rejects.toMatchObject({ code: 'canvas.component.handle-collision' });
    expect(await store.read({ boardId: seed.id })).toEqual(saved);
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

const target = { screenId: 'start', handle: 'title' };
const initial = { componentId: 'test-card', text: 'Legacy text', expectedRevision: 0 };

it('edits decoded slots while preserving quoted attributes, comments and neighboring source exactly', async () => {
  const { call, store, seed } = htmlFixture();
  const prefix = '  2 < 3 <!-- <p data-prop="phantom">fake</p> > -->';
  const opening = `<b title=">" aria-label='>' data-prop="&#95;_proto__">`;
  const suffix = '</b> <em  title="keep">Other</em>\n';
  const key = '__proto__';
  await call('design.component.create', {
    ...initial, ...target, html: prefix + opening + 'Default' + suffix,
    properties: { [key]: 'text' }, props: { [key]: '<b>&</b>' },
  });
  const saved = await store.read({ boardId: seed.id });
  expect(saved?.instances[0]?.props).toEqual({ [key]: '<b>&</b>' });
  expect(saved?.screens[0]?.html).toBe(
    '<h1 data-agent-element="title">' + prefix + opening + '&lt;b&gt;&amp;&lt;/b&gt;' + suffix + '</h1><!-- keep -->',
  );
  expect(saved?.revision).toBe(1);
});

it('does not mistake an unquoted slash in a boolean input attribute for a tag delimiter', async () => {
  const { call, store, seed } = htmlFixture();
  await call('design.component.create', {
    ...initial, ...target, html: '<input data-prop=visible data-value=tail/><span>Next</span>',
    properties: { visible: 'boolean' }, props: { visible: false },
  });
  const snapshot = await store.read({ boardId: seed.id });
  expect(snapshot?.screens[0]?.html).toBe(
    '<h1 data-agent-element="title"><input data-prop=visible data-value=tail/ hidden><span>Next</span></h1><!-- keep -->',
  );
  await call('design.component.setProps', { ...target, props: { visible: true }, expectedRevision: 1 });
  expect((await store.read({ boardId: seed.id }))?.screens[0]?.html).toBe(
    '<h1 data-agent-element="title"><input data-prop=visible data-value=tail/><span>Next</span></h1><!-- keep -->',
  );
});

it('keeps a slash delimiter separate from a neighboring unquoted value when removing hidden', async () => {
  const { call, store, seed } = htmlFixture();
  await call('design.component.create', {
    ...initial, ...target, html: '<input data-prop=visible value=tail hidden/>',
    properties: { visible: 'boolean' }, props: { visible: true },
  });
  expect((await store.read({ boardId: seed.id }))?.screens[0]?.html).toBe(
    '<h1 data-agent-element="title"><input data-prop=visible value=tail /></h1><!-- keep -->',
  );
});

it('checks slot ranges in the linked element’s fragment context', async () => {
  const { call, store, seed, dependencies } = htmlFixture();
  const select = '<select data-agent-element="title"><option>Keep</option></select>';
  await store.commit({ boardId: seed.id, principal: dependencies.principal, run: { id: 'seed' }, expectedRevision: 0,
    next: { ...seed, revision: 1, screens: [{ ...seed.screens[0]!, html: select }] } });
  const before = await store.read({ boardId: seed.id });
  await expect(call('design.component.create', {
    ...initial, ...target, expectedRevision: 1, html: '<span data-prop="label">Default</span>',
    properties: { label: 'text' },
  })).rejects.toMatchObject({ code: 'canvas.component.unused-property' });
  expect(await store.read({ boardId: seed.id })).toEqual(before);
});

it.each([
  ['<script data-prop="slot">"x"</script>', 'explicit source boundaries'],
  ['<style data-prop="slot">p {color: red}</style>', 'explicit source boundaries'],
  ['<textarea data-prop="slot">default</textarea>', 'explicit source boundaries'],
  ['<svg><title data-prop="slot">default</title></svg>', 'explicit source boundaries'],
  ['<template><b data-prop="slot">default</b></template>', 'safe HTML parent context'],
  ['<input data-prop="slot" hidden HIDDEN="until-found">', 'duplicate-attribute'],
  ['<span data-prop="slot" />', 'non-void-html-element-start-tag-with-trailing-solidus'],
  ['<span data-prop="slot" title=">', 'eof-in-tag'],
  ['<!-- >', 'eof-in-comment'],
  ['<!doctype', 'eof-in-doctype'],
  ['<span data-prop="slot">Default</span><div>', 'closing boundary'],
])('rejects unsafe component source %s before committing', async (html, message) => {
  const { call, store, seed } = htmlFixture();
  const before = await store.read({ boardId: seed.id });
  const command = call('design.component.create', { ...initial, html, properties: { slot: 'boolean' } });
  await expect(command).rejects.toBeInstanceOf(CanvasInputError);
  await expect(command).rejects.toMatchObject({ code: 'canvas.component.context', message: expect.stringContaining(message) });
  expect(await store.read({ boardId: seed.id })).toEqual(before);
});

it('treats raw-text lookalikes as text and refuses them as declarations', async () => {
  const { call, store, seed } = htmlFixture();
  const html = '<textarea><span data-prop="missing">Not a slot</span></textarea>';
  await expect(call('design.component.create', { ...initial, html, properties: { missing: 'text' } }))
    .rejects.toMatchObject({ code: 'canvas.component.unused-property' });
  expect(await store.read({ boardId: seed.id })).toEqual(seed);
});

it('enforces the 64-key runtime boundary for declarations and values', async () => {
  const { call, store, seed } = htmlFixture();
  const names = Array.from({ length: 65 }, (_, index) => 'p' + index);
  const definition = (keys: string[]) => ({
    html: keys.map(key => '<span data-prop="' + key + '">Default</span>').join(''),
    properties: Object.fromEntries(keys.map(key => [key, 'text'])),
  });
  await expect(call('design.component.create', { ...initial, ...definition(names) })).rejects.toMatchObject({
    code: 'canvas.input.field', message: 'properties must contain at most 64 property types. Details: canvas.input.field',
  });
  expect(await store.read({ boardId: seed.id })).toEqual(seed);
  await call('design.component.create', { ...initial, ...target, ...definition(names.slice(0, 64)) });
  const before = await store.read({ boardId: seed.id });
  await expect(call('design.component.setProps', {
    ...target, expectedRevision: 1, props: Object.fromEntries(names.map(key => [key, 'value'])),
  })).rejects.toMatchObject({
    code: 'canvas.input.field', message: 'props must contain 1–64 property values. Details: canvas.input.field',
  });
  expect(await store.read({ boardId: seed.id })).toEqual(before);
});

it('fails closed on rich writes with scan alone and still creates, updates and detaches legacy text', async () => {
  const { call, seed, store } = htmlFixture({ withAnalysis: false });
  const missing = {
    code: 'canvas.port.missing', message: 'Bind CanvasHtmlPort.analyze to use HTML component writes. Details: canvas.port.missing',
  };
  await expect(call('design.component.create', { ...initial, html: '<b>Rich</b>' })).rejects.toMatchObject(missing);
  expect(await store.read({ boardId: seed.id })).toEqual(seed);
  await call('design.component.create', { ...initial, ...target });
  const before = await store.read({ boardId: seed.id });
  await expect(call('design.component.update', { ...initial, expectedRevision: 1, html: '<b>Rich</b>' })).rejects.toMatchObject(missing);
  expect(await store.read({ boardId: seed.id })).toEqual(before);
  await call('design.component.update', { ...initial, expectedRevision: 1, text: 'Updated <text>' });
  await call('design.component.detach', { ...target, expectedRevision: 2 });
  const after = await store.read({ boardId: seed.id });
  expect(after?.revision).toBe(3);
  expect(after?.instances).toEqual([]);
  expect(after?.screens[0]?.html).toBe('<h1 data-agent-element="title">Updated &lt;text&gt;</h1><!-- keep -->');
});


it('rolls back all linked screens when the last screen exceeds the UTF-8 expansion limit', async () => {
  const { call, store, seed, dependencies } = htmlFixture();
  const last = '<section data-agent-element="last">Old</section>' + '界'.repeat(87_350);
  await store.commit({ boardId: seed.id, principal: dependencies.principal, run: { id: 'seed' }, expectedRevision: 0,
    next: { ...seed, revision: 1, screens: [seed.screens[0]!, { ...seed.screens[1]!, html: last }] } });
  await call('design.component.create', { ...initial, ...target, html: '<b>Short</b>', expectedRevision: 1 });
  await call('design.component.bind', { componentId: initial.componentId, screenId: 'detail', handle: 'last', expectedRevision: 2 });
  const before = await store.read({ boardId: seed.id });
  const checkpoints = await store.checkpoints({ boardId: seed.id });
  await expect(call('design.component.update', { ...initial, html: '<b>' + '界'.repeat(100) + '</b>', expectedRevision: 3 }))
    .rejects.toMatchObject({ code: 'canvas.component.limit', message: 'Expansion exceeds 262144 bytes. Details: canvas.component.limit' });
  expect(await store.read({ boardId: seed.id })).toEqual(before);
  expect(await store.checkpoints({ boardId: seed.id })).toEqual(checkpoints);
});


it('keeps nested legacy markup on detach and protects a linked root from host replacement', async () => {
  const { call, store, seed, dependencies } = htmlFixture();
  const original = '<section data-agent-element="title"><b data-agent-element="child">Nested</b></section>';
  const principal = dependencies.principal;
  const boardId = seed.id;
  const run = { id: 'seed' };
  const child = { screenId: 'start', handle: 'child', componentId: 'label' };
  await store.commit({ boardId, principal, run, expectedRevision: 0, next: {
    ...seed, revision: 1, screens: [{ ...seed.screens[0]!, html: original }],
    components: [{ id: 'label', text: 'Label' }],
    instances: [{ ...child, handle: 'title' }, child],
  } });
  await call('design.component.detach', { ...target, handle: 'child', expectedRevision: 1 });
  const before = await store.read({ boardId });
  expect(before?.screens[0]?.html).toBe(original);
  expect(before?.instances).toEqual([{ ...child, handle: 'title' }]);

  const host = bindCanvasDesignCommands({
    ...dependencies, html: createCanvasHtmlPort({ scan: scanHtmlRegions, analyze: createSourceAnalysis() }),
  }, { ids: { newId: () => 'unused' }, authorize: async () => ({ boardId, principal, run: { id: 'host' } }) });
  const update = (html: string) => host.mutate({ appId: 'app', boardId, mutation: {
    command: 'screen.update', screenId: 'start', revision: 0, patch: { html },
  } });
  await expect(update('<section>Removed</section>')).rejects.toMatchObject({ code: 'canvas.component.referenced-handle' });
  await expect(update(original.replace('Nested', 'Changed'))).rejects.toMatchObject({ code: 'canvas.component.owned' });
  expect(await store.read({ boardId })).toEqual(before);
  await expect(update(original + '<p>Sibling</p>')).resolves.toMatchObject({ boardRevision: 3 });
});
