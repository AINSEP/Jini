import { buildA2uiCatalogFromRegistry } from '@jini-ai/ui/a2ui';
import { describe, expect, it } from 'vitest';
import { z } from 'zod/v3';
import { compileCanvas, createCanvasCatalog, type CanvasChildSlot } from '../index.js';

const slots = new Map<string, CanvasChildSlot>([['host.tabs', {
  keys: ['tabs'],
  encode: nodes => ({ tabs: nodes.map(({ id, label }) => ({ child: id, title: label ?? id })) }),
}]]);
const propsSchema = z.object({ tabs: z.array(z.object({ child: z.string(), title: z.string() })).min(1) }).strict();
const manifest = { id: 'host.tabs', provider: 'host', description: 'Group page sections', capabilities: ['tabs'], propsSchema };

describe('Canvas runtime catalog', () => {
  it('builds discovery and A2UI validation from the same schemas and orders named child slots', () => {
    const { catalog, query } = createCanvasCatalog({
      catalogId: 'host', manifests: [manifest], buildCatalog: buildA2uiCatalogFromRegistry,
    }, { childSlots: slots });
    expect(catalog.runtime.components.get(manifest.id)?.propsSchema).toBe(propsSchema);
    expect(query.search({ query: 'page sections' })).toEqual([{
      id: 'host.tabs', provider: 'host', capabilities: ['tabs'], description: 'Group page sections', score: 2,
    }]);
    expect(query.describe({ id: 'host.tabs' })).toMatchObject({
      propsSchema: { type: 'object', required: ['tabs'], properties: { tabs: { type: 'array', minItems: 1 } } },
    });
    expect(query.describe({ id: 'Text' })).toMatchObject({ propsSchema: { required: ['text'] } });
    expect(query.describe({ id: 'Tabs' })).toBeNull();
    expect(compileCanvas({
      surfaceId: 'one', catalog, value: { version: 1, catalogId: 'host', title: 'Tabs', nodes: [
        { id: 'root', component: 'host.tabs', props: {}, children: ['later', 'earlier'] },
        { id: 'earlier', component: 'Text', props: { text: 'Earlier' } },
        { id: 'later', component: 'Text', label: 'Second', props: { text: 'Later' } },
      ] },
    })).toMatchObject({ ok: true, messages: [{}, { updateComponents: { components: [
      { id: 'root', component: 'host.tabs', tabs: [{ child: 'later', title: 'Second' }, { child: 'earlier', title: 'earlier' }] },
      { id: 'earlier' }, { id: 'later' },
    ] } }] });
  });
});
