import { describe, expect, it } from 'vitest';
import type { DiagramSpec } from '@jini-ai/core/contracts/diagrams';
import { diagramListEdgeText, diagramListRows, isPreferredDiagram, loadDiagramProvider, mountDiagram } from '../browser.js';
import { createDiagramProviderRegistry } from '../registry.js';

const spec: DiagramSpec = { nodes: [{ id: 'a', title: 'A' }], edges: [] };
function host(): HTMLElement {
  const element = document.createElement('div'); document.body.append(element); return element;
}

describe('loadDiagramProvider', () => {
  it('imports the admitted module URL and requires a mount export', async () => {
    const urls: string[] = [];
    const module = { mount: () => ({ update() {}, destroy() {} }) };
    const loaded = await loadDiagramProvider({ url: '/verified/provider.js' }, { importModule: async ({ url }) => { urls.push(url); return module; } });
    expect(loaded).toBe(module);
    expect(urls).toEqual(['/verified/provider.js']);
    await expect(loadDiagramProvider({ url: '/bad.js' }, { importModule: async () => ({}) })).rejects.toThrow('Diagram provider must export mount.');
  });

  it('codes invalid module exports and preserves import failures as causes', async () => {
    await expect(loadDiagramProvider({ url: '/bad.js' }, { importModule: async () => ({ mount: 'invalid' }) }))
      .rejects.toMatchObject({ code: 'DIAGRAM_PROVIDER_INVALID_MODULE', message: 'Diagram provider must export mount.' });
    const cause = new Error('Bundle integrity check failed.');
    await expect(loadDiagramProvider({ url: '/bad.js' }, { importModule: async () => { throw cause; } }))
      .rejects.toMatchObject({
        code: 'DIAGRAM_PROVIDER_IMPORT_FAILED',
        message: 'Could not import diagram provider: Bundle integrity check failed.',
        cause,
      });
  });
});

describe('mountDiagram', () => {
  it('shows the list while no provider is admitted', async () => {
    const element = host();
    const mounted = mountDiagram({ element, spec, registry: createDiagramProviderRegistry({ providers: [] }) });
    await mounted.ready;
    expect(element.querySelector('.jini-diagram-list')).not.toBeNull();
    expect(element.querySelector('[data-diagram-failure]')).toBeNull();
    mounted.destroy({});
  });

  it('shows actual arrow modes and both row references in the no-provider list', async () => {
    const element = host();
    const relationshipSpec: DiagramSpec = {
      nodes: ['a', 'b'].map(id => ({ id, title: id, rows: [{ id: 'id', label: 'ID' }, { id: 'owner', label: 'Owner' }] })),
      edges: [
        { from: 'a', to: 'b' },
        { from: 'a', fromRow: 'id', to: 'b', toRow: 'owner', arrow: 'end' },
        { from: 'a', fromRow: 'owner', to: 'b', toRow: 'id', arrow: 'both', label: 'reciprocal' },
        { from: 'a', fromRow: 'id', to: 'b', toRow: 'owner', arrow: 'none' },
        { from: 'a', to: 'b', toRow: 'id' },
      ],
    };
    const mounted = mountDiagram({ element, spec: relationshipSpec, registry: createDiagramProviderRegistry({ providers: [] }) });
    await mounted.ready;
    expect(Array.from(element.querySelectorAll('.jini-diagram-list-edges li'), item => item.textContent)).toEqual([
      'a → b', 'a[id] → b[owner]', 'a[owner] ↔ b[id] (reciprocal)', 'a[id] — b[owner]', 'a → b[id]',
    ]);
    mounted.destroy({});
  });

  it('falls through a failing provider to the next one', async () => {
    const drawn: string[] = [];
    const providers = createDiagramProviderRegistry({ providers: [
      { id: 'broken', kinds: ['diagram'], enabled: true, load: async () => { throw new Error('bundle missing'); } },
      { id: 'good', kinds: ['diagram'], enabled: true, load: async () => ({ mount: ({ element }) => {
        drawn.push('good'); element.textContent = 'good';
        return { update() {}, destroy() {} };
      } }) },
    ] });
    const element = host();
    const errors: unknown[] = [];
    const mounted = mountDiagram({ element, spec, registry: providers }, { onProviderError: ({ provider, error }) => errors.push([provider, (error as Error).message]) });
    await mounted.ready;
    expect(drawn).toEqual(['good']);
    expect(errors).toEqual([['broken', 'bundle missing']]);
    expect(element.querySelector('[data-diagram-renderer]')!.textContent).toBe('good');
    mounted.destroy({});
  });

  it('keeps the list and shows a failure notice when every provider fails', async () => {
    const providers = createDiagramProviderRegistry({ providers: [
      { id: 'broken', kinds: ['diagram'], enabled: true, load: async () => { throw new Error('bundle missing'); } },
    ] });
    const element = host();
    const mounted = mountDiagram({ element, spec, registry: providers });
    await mounted.ready;
    expect(element.querySelector('[data-diagram-failure]')!.textContent).toContain('Diagram rendering failed');
    expect(element.querySelector('.jini-diagram-list')).not.toBeNull();
    mounted.destroy({});
  });

  it('pins an explicit provider ahead of the site default', async () => {
    const drawn: string[] = [];
    const recorder = (id: string) => ({ id, kinds: ['diagram'], enabled: true, load: async () => ({ mount: ({ element }: { element: HTMLElement }) => {
      drawn.push(id); element.textContent = id;
      return { update() {}, destroy() {} };
    } }) });
    const providers = createDiagramProviderRegistry({ providers: [recorder('plugin.site'), recorder('plugin.explicit')] });
    const element = host();
    const mounted = mountDiagram({ element, spec, registry: providers }, { siteProvider: 'plugin.site', provider: 'plugin.explicit' });
    await mounted.ready;
    expect(drawn).toEqual(['plugin.explicit']);
    mounted.destroy({});
  });

  it('updates the active provider and destroys it, ignoring later updates', async () => {
    const events: string[] = [];
    const providers = createDiagramProviderRegistry({ providers: [
      { id: 'test', kinds: ['diagram'], enabled: true, load: async () => ({ mount: () => ({
        update({ spec: next }) { events.push(`update:${next.nodes.length}`); },
        destroy() { events.push('destroy'); },
      }) }) },
    ] });
    const element = host();
    const mounted = mountDiagram({ element, spec, registry: providers });
    await mounted.ready;
    await mounted.update({ spec: { ...spec, nodes: [...spec.nodes, { id: 'b', title: 'B' }] } });
    expect(events).toEqual(['update:2']);
    mounted.destroy({}); mounted.destroy({});
    await mounted.update({ spec });
    expect(events).toEqual(['update:2', 'destroy']);
  });
});

it('formats fallback row labels in order, including an explicitly empty detail', () => {
  expect(diagramListRows(undefined)).toBeUndefined();
  expect(diagramListRows([])).toBeUndefined();
  expect(diagramListRows([{ id: '1', label: 'Name' }, { id: '2', label: 'Type', detail: '' }]))
    .toEqual(['Name', 'Type ()']);
});

it('reuses only the active instance of the preferred provider', () => {
  const current = { entry: { id: 'a' } };
  expect(isPreferredDiagram(current, { id: 'a' })).toBe(true);
  expect(isPreferredDiagram(current, { id: 'b' })).toBe(false);
  expect(isPreferredDiagram(current, undefined)).toBe(false);
  expect(isPreferredDiagram(undefined, { id: 'a' })).toBe(false);
});

it('preserves edge direction and distinguishes empty labels from missing labels', () => {
  expect(diagramListEdgeText({ from: 'a', to: 'b' })).toBe('a → b');
  expect(diagramListEdgeText({ from: 'b', to: 'a', label: '' })).toBe('b → a ()');
});
