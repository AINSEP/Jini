import { createLabCatalog } from '@jini-ai/protocol/a2ui';
import { describe, expect, it } from 'vitest';
import { compileCanvas, editCanvas, normalizeCanvasRoot, rebaseCanvas, type CanvasDocument } from '../index.js';

import { legacyPage, mapLegacyPage } from './fixtures/legacy-page.js';

const catalog = { runtime: createLabCatalog({}) };
const page: CanvasDocument = {
  version: 1, catalogId: catalog.runtime.catalogId, title: 'Notes', dataModel: { title: 'Today' },
  nodes: [
    { id: 'root', component: 'Column', props: {}, children: ['text'] },
    { id: 'text', component: 'Text', props: { text: { path: '/title' } } },
  ],
};
const text = (id: string) => ({ id, component: 'Text', props: { text: id } });
const append = (id: string): CanvasDocument => ({
  ...page, nodes: [{ ...page.nodes[0]!, children: ['text', id] }, page.nodes[1]!, text(id)],
});

describe('Canvas documents', () => {
  it('round trips the snapshot and emits catalog-specific v1.0 wire props and model', () => {
    const compiled = compileCanvas({ value: JSON.parse(JSON.stringify(page)), catalog, surfaceId: 'page' });
    expect(compiled).toEqual({
      ok: true, document: page, messages: [
        { version: 'v1.0', createSurface: { surfaceId: 'page', catalogId: page.catalogId } },
        { version: 'v1.0', updateComponents: { surfaceId: 'page', components: [
          { id: 'root', component: 'Column', children: ['text'] },
          { id: 'text', component: 'Text', text: { path: '/title' } },
        ] } },
        { version: 'v1.0', updateDataModel: { surfaceId: 'page', value: { title: 'Today' } } },
      ],
    });
  });

  it.each([
    { component: 'Unavailable', props: {}, code: 'unknown-component' },
    { component: 'Text', props: { text: false }, code: 'invalid-props' },
    { component: 'Column', props: {}, children: ['none'], code: 'missing-child' },
    { component: 'Column', props: {}, children: ['root'], code: 'cycle' },
    { component: 'Text', props: { text: 'yes', onClick: () => 0 }, code: 'invalid-document' },
  ])('rejects invalid documents with $code', ({ code, ...invalid }) => {
    const value = { ...page, nodes: [page.nodes[0], { id: 'text', ...invalid }] };
    expect(compileCanvas({ value, catalog, surfaceId: 'page' })).toMatchObject({ ok: false, issue: { code } });
  });

  it('normalizes a legacy root without reassigning existing IDs or losing references', () => {
    const nodes = [{ ...page.nodes[0]!, id: 'old' }, page.nodes[1]!];
    expect(normalizeCanvasRoot({ nodes, rootId: 'old' })).toEqual(page.nodes);
    expect(normalizeCanvasRoot({ nodes: [...nodes, text('root')], rootId: 'old' })).toBeNull();
  });
});

describe('Canvas rebase', () => {
  it('merges disjoint edits, retaining remote append order followed by local additions', () => {
    const local = { ...append('here'), title: 'Edited' };
    const remote = { ...append('there'), dataModel: { title: 'Tomorrow' } };
    const result = rebaseCanvas({ base: page, local, remote, catalog });
    expect(result).toMatchObject({
      ok: true, document: {
        title: 'Edited', dataModel: { title: 'Tomorrow' },
        nodes: [{ children: ['text', 'there', 'here'] }, { id: 'text' }, { id: 'there' }, { id: 'here' }],
      },
    });
  });

  it('compares object fields structurally and keeps ordered arrays significant', () => {
    const base = { ...page, dataModel: { object: { a: 1, b: 2 } } };
    const local = { ...base, dataModel: { object: { b: 2, a: 1 } } };
    const remote = { ...base, dataModel: { object: { a: 3, b: 2 } } };
    expect(rebaseCanvas({ base, local, remote, catalog })).toEqual({ ok: true, document: remote });
    const wide = append('tail');
    const reordered = { ...wide, nodes: [{ ...wide.nodes[0]!, children: ['tail', 'text'] }, ...wide.nodes.slice(1)] };
    const grown = { ...wide, nodes: [{ ...wide.nodes[0]!, children: ['text', 'tail', 'new'] }, ...wide.nodes.slice(1), text('new')] };
    expect(rebaseCanvas({ base: wide, local: reordered, remote: grown, catalog })).toMatchObject({ ok: false, issue: { code: 'conflict' } });
  });

  it('rejects delete vs edit and a merge assigning a shared child to two parents', () => {
    const deleted = { ...page, nodes: [{ ...page.nodes[0]!, children: [] }] };
    const edited = { ...page, nodes: [page.nodes[0]!, { ...page.nodes[1]!, props: { text: 'changed' } }] };
    expect(rebaseCanvas({ base: page, local: deleted, remote: edited, catalog })).toMatchObject({ ok: false, issue: { code: 'conflict' } });
    const branch = (id: string): CanvasDocument => ({
      ...deleted, nodes: [
        { ...page.nodes[0]!, children: [id] },
        { id, component: 'Column', props: {}, children: ['leaf'] },
        text('leaf'),
      ],
    });
    expect(rebaseCanvas({ base: deleted, local: branch('one'), remote: branch('two'), catalog })).toMatchObject({
      ok: false, issue: { code: 'multiple-parents' },
    });
  });
});

describe('Canvas edits', () => {
  it('inserts, reorders, configures and removes a subtree without mutating the saved input', () => {
    const edit = (document: CanvasDocument, command: Parameters<typeof editCanvas>[0]['edit']) => {
      const result = editCanvas({ document, edit: command, catalog });
      if (!result.ok) throw new Error(result.issue.code);
      return result.document;
    };
    const inserted = edit(page, {
      kind: 'insert', parentId: 'root', node: { id: 'card', component: 'Card', props: {}, children: ['card-text'] },
      descendants: [text('card-text')],
    });
    const moved = edit(inserted, { kind: 'move', id: 'card', parentId: 'root', index: 0 });
    expect(moved.nodes[0]?.children).toEqual(['card', 'text']);
    const configured = edit(moved, { kind: 'configure', id: 'card-text', props: { text: 'New' }, label: 'Note' });
    expect(configured.nodes.find(node => node.id === 'card-text')).toMatchObject({ label: 'Note', props: { text: 'New' } });
    expect(edit(configured, { kind: 'remove', id: 'card' })).toEqual(page);
    expect(page.nodes[0]?.children).toEqual(['text']);
  });

  it('rejects palette items with invalid child slots and moving root', () => {
    expect(editCanvas({ document: page, catalog, edit: {
      kind: 'insert', parentId: 'text', node: text('new'),
    } })).toMatchObject({ ok: false, issue: { code: 'invalid-child-slot' } });
    expect(editCanvas({ document: page, catalog, edit: {
      kind: 'move', id: 'root', parentId: 'text', index: 0,
    } })).toMatchObject({ ok: false, issue: { code: 'invalid-edit' } });
  });
});

describe('concurrent append constraints', () => {
  const appendAll = (...ids: string[]): CanvasDocument => ({
    ...page, nodes: [{ ...page.nodes[0]!, children: ['text', ...ids] }, page.nodes[1]!, ...ids.map(text)],
  });

  it('rejects contradictory orders for the same appended children', () => {
    expect(rebaseCanvas({ base: page, local: appendAll('alpha', 'beta'), remote: appendAll('beta', 'alpha'), catalog }))
      .toMatchObject({ ok: false, issue: { code: 'conflict' } });
  });

  it('preserves both sides of a shared anchor', () => {
    const local = appendAll('local', 'shared', 'last');
    const remote = appendAll('remote', 'shared', 'after');
    const result = rebaseCanvas({ base: page, local, remote, catalog });
    expect(result.ok).toBe(true);
    expect(result.ok && result.document.nodes[0]?.children).toEqual(['text', 'remote', 'local', 'shared', 'after', 'last']);
  });

  it('can put local children first between shared anchors', () => {
    const local = appendAll('local', 'shared', 'last');
    const remote = appendAll('remote', 'shared', 'after');
    const result = rebaseCanvas({ base: page, local, remote, catalog }, { appendOrder: 'local-first' });
    expect(result.ok && result.document.nodes[0]?.children).toEqual(['text', 'local', 'remote', 'shared', 'last', 'after']);
  });

  it('distinguishes an absent data model from an explicit null field in canonical comparison', () => {
    const { dataModel: _model, ...base } = page;
    expect(rebaseCanvas({ base, local: { ...base, dataModel: { title: null } }, remote: { ...base, title: 'Changed' }, catalog }))
      .toMatchObject({ ok: true, document: { title: 'Changed', dataModel: { title: null } } });
  });
});

describe('host-owned legacy mapping', () => {
  it('round trips a migrated legacy snapshot without losing IDs, child order or bindings', () => {
    const snapshot = mapLegacyPage({ source: legacyPage, catalogId: catalog.runtime.catalogId });
    const result = compileCanvas({ value: JSON.parse(JSON.stringify(snapshot)), catalog, surfaceId: 'migrated' });
    expect(result).toMatchObject({
      ok: true,
      document: {
        version: 1, title: legacyPage.spec.title, dataModel: { heading: 'Today' },
        nodes: [
          { id: 'root', children: ['body-id', 'heading-id'] },
          { id: 'heading-id', component: 'Text', props: { text: { path: '/heading' } } },
          { id: 'body-id', component: 'Text', props: { text: 'Legacy body' } },
        ],
      },
      messages: [
        { createSurface: { surfaceId: 'migrated' } },
        { updateComponents: { components: [
          { id: 'root', component: 'Column', children: ['body-id', 'heading-id'] },
          { id: 'heading-id', text: { path: '/heading' } },
          { id: 'body-id', text: 'Legacy body' },
        ] } },
        { updateDataModel: { value: { heading: 'Today' } } },
      ],
    });
    expect(snapshot).not.toHaveProperty('bindings');
    expect(snapshot).not.toHaveProperty('params');
    expect(legacyPage.spec.root).toBe('legacy-layout-id');
  });

  it('reports unsupported widgets by original ID instead of dropping them', () => {
    const source = { ...legacyPage, spec: { ...legacyPage.spec, nodes: legacyPage.spec.nodes.map(node =>
      node.id === 'body-id' ? { ...node, type: 'Meter' } : node) } };
    const value = mapLegacyPage({ source, catalogId: catalog.runtime.catalogId });
    expect(compileCanvas({ value, catalog, surfaceId: 'migrated' })).toEqual({
      ok: false, issue: { code: 'unknown-component', nodeId: 'body-id' },
    });
  });
});
