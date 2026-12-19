import { createElement, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { A2uiSurfaceRenderer, buildA2uiCatalogFromRegistry } from '@jini-ai/ui/a2ui';
import { CanvasEditor } from '@jini-ai/canvas/views';
import { createCanvasCatalog } from '@jini-ai/canvas/views/core';

const { catalog } = createCanvasCatalog({
  catalogId: 'example', manifests: [], buildCatalog: buildA2uiCatalogFromRegistry,
});
const registry = { resolveById: () => null };
const text = (id, value) => ({ id, component: 'Text', props: { text: value } });
const initial = {
  revision: 'r1',
  document: {
    version: 1, catalogId: 'example', title: 'Packed example', nodes: [
      { id: 'root', component: 'Column', props: { align: 'end', justify: 'center' }, children: ['row', 'bottom'] },
      { id: 'row', component: 'Row', props: { align: 'center', justify: 'spaceBetween' }, children: ['left', 'right'] },
      text('left', 'Left'), text('right', 'Right'), text('bottom', 'Bottom'),
    ],
  },
};
const writes = [];
let page = initial;
const ports = {
  catalog, clock: { nowMs: () => 0 }, ids: { next: () => 'action' },
  newNodeId: () => 'added', palette: [{ component: 'Text', label: 'Text',
    create: ({ id }) => ({ node: text(id, 'New component') }) }],
  store: {
    load: async () => page,
    save: async ({ expectedRevision, ...request }) => {
      if (expectedRevision !== page.revision) return { status: 'stale', current: page };
      writes.push({ expectedRevision, ...request });
      page = { revision: 'r2', document: request.document };
      return { status: 'saved', page };
    },
  },
  render: props => createElement(A2uiSurfaceRenderer, { ...props, registry }),
};

function Host() {
  const [saved, setSaved] = useState(null);
  const composed = useMemo(() => ({
    ...ports,
    store: { ...ports.store, save: async (request) => {
      const result = await ports.store.save(request);
      setSaved(writes.at(-1));
      return result;
    } },
  }), []);
  return createElement('main', {},
    createElement(CanvasEditor, { pageId: 'example', ports: composed }),
    createElement('pre', { 'data-testid': 'saved' }, saved === null ? '' : JSON.stringify(saved)));
}

createRoot(document.getElementById('app')).render(createElement(Host));
