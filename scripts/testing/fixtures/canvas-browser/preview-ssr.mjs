import assert from 'node:assert/strict';
import { createElement, version } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { A2uiSurfaceRenderer, buildA2uiCatalogFromRegistry } from '@jini-ai/ui/a2ui';
import { createCanvasCatalog } from '@jini-ai/canvas/views/core';
import { ViewCanvas } from '@jini-ai/canvas/views';

const { catalog } = createCanvasCatalog({ catalogId: 'demo', manifests: [], buildCatalog: buildA2uiCatalogFromRegistry });
const document = { version: 1, catalogId: 'demo', title: 'Packed',
  nodes: [{ id: 'root', component: 'Text', props: { text: 'Seeded content' } }] };
const ports = {
  catalog, clock: { nowMs: () => 0 }, ids: { next: () => 'action' },
  render: props => createElement(A2uiSurfaceRenderer, {
    ...props, registry: { resolveById: () => null },
    decorate: (_id, child) => createElement('a', { href: '/details' }, child),
  }),
};
const render = mode => renderToStaticMarkup(createElement(ViewCanvas, { pageId: 'page', document, ports, mode }));
assert.match(version, new RegExp(`^${process.argv[2]}\\.`));
assert.match(render('preview'), /^<div inert=""><a href="\/details">.*Seeded content/);
assert.match(render('live'), /^<div><a href="\/details">.*Seeded content/);
