/** The browser registry is the headless catalog plus a component: same id, schema and provider. */
import { describe, expect, it, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import type { ComponentType } from 'react';
import { z } from 'zod/v3';
import { createA2uiInterpreter, createLabCatalog } from '@jini-ai/protocol/a2ui';
import { A2uiSurfaceRenderer } from '../../a2ui/renderer.js';
import { buildA2uiCatalogFromRegistry } from '../../a2ui/catalog-from-registry.js';
import { DEFAULT_INTERACTIVE_UI_REGISTRY } from '../../interactive-ui/index.js';
import { InteractiveUiRegistry, type InteractiveComponentEntry } from '../../interactive-ui/registry.js';
import type { DiagramProviderEntry, DiagramSpec } from '@jini-ai/core/contracts/diagrams';
import { createDiagramProviderRegistry, selectDiagramProviders } from '../registry.js';
import { createDiagramInteractiveRegistry, DiagramHost } from '../react.js';
import { DIAGRAM_COMPONENT_ID, diagramCatalogManifests } from '../catalog-manifests.js';

function recorder(id: string, mounted: { provider: string; spec: DiagramSpec }[], enabled = true): DiagramProviderEntry<HTMLElement> {
  return { id, kinds: ['diagram'], enabled, load: async () => ({ mount: ({ spec, element }) => {
    mounted.push({ provider: id, spec }); element.textContent = `drawn by ${id}`;
    return { update() {}, destroy() {} };
  } }) };
}
const empty = new InteractiveUiRegistry({ entries: [] });
const er: DiagramSpec = {
  direction: 'right',
  nodes: [
    { id: 'customers', title: 'customers', rows: [{ id: 'id', label: 'id', badge: 'PK' }] },
    { id: 'orders', title: 'orders', rows: [{ id: 'customer_id', label: 'customer_id', badge: 'FK' }] },
  ],
  edges: [{ from: 'orders', to: 'customers', fromRow: 'customer_id', toRow: 'id', label: 'belongs to' }],
};

describe('createDiagramInteractiveRegistry attaches a component to the catalog manifest', () => {
  it('lists exactly the catalog manifest, provider and capabilities', () => {
    const providers = createDiagramProviderRegistry({ providers: [recorder('plugin.off', [], false), recorder('plugin.dagre', [])] });
    const registry = createDiagramInteractiveRegistry({ registry: empty, providers }, { siteProvider: 'plugin.dagre' });
    const catalog = diagramCatalogManifests({ providers: [{ id: 'plugin.dagre' }] }, { siteProvider: 'plugin.dagre' });
    expect(registry.list().map(({ id, provider, capabilities }) => ({ id, provider, capabilities })))
      .toEqual(catalog.map(({ id, provider, capabilities }) => ({ id, provider, capabilities })));
    expect(registry.resolveById({ id: DIAGRAM_COMPONENT_ID })!.Component).toBeTypeOf('function');
  });

  it('keeps non-diagram entries and replaces earlier diagram entries', () => {
    const table = { id: 'native.data-table', provider: 'native', capabilities: ['data-table'], propsSchema: z.object({}), Component: () => null } satisfies InteractiveComponentEntry;
    const first = createDiagramInteractiveRegistry({ registry: new InteractiveUiRegistry({ entries: [table] }), providers: createDiagramProviderRegistry({ providers: [recorder('plugin.a', [])] }) });
    const next = createDiagramInteractiveRegistry({ registry: first, providers: createDiagramProviderRegistry({ providers: [] }) });
    expect(next.list().map(({ id }) => id)).toEqual([DIAGRAM_COMPONENT_ID, 'native.data-table']);
    expect(next.resolveById({ id: DIAGRAM_COMPONENT_ID })?.provider).toBe('core.list');
  });

  it('renders the accessible list fallback when no provider is enabled', async () => {
    const registry = createDiagramInteractiveRegistry({ registry: empty, providers: createDiagramProviderRegistry({ providers: [recorder('plugin.off', [], false)] }) });
    const Component = registry.resolveById({ id: DIAGRAM_COMPONENT_ID })!.Component as unknown as ComponentType<DiagramSpec>;
    const view = render(<Component {...er} />);
    await waitFor(() => expect(view.container.querySelector('.jini-diagram-list')).not.toBeNull());
    expect(view.container.textContent).toContain('customers');
    expect(view.container.textContent).toContain('orders[customer_id] → customers[id] (belongs to)');
  });

  it('draws with the admitted provider, passing the spec through', async () => {
    const mounted: { provider: string; spec: DiagramSpec }[] = [];
    const providers = createDiagramProviderRegistry({ providers: [recorder('plugin.dagre', mounted)] });
    const Component = createDiagramInteractiveRegistry({ registry: empty, providers }).resolveById({ id: DIAGRAM_COMPONENT_ID })!.Component as unknown as ComponentType<DiagramSpec>;
    const view = render(<Component {...er} />);
    await waitFor(() => expect(mounted).toHaveLength(1));
    expect(mounted[0]!.provider).toBe('plugin.dagre');
    expect(mounted[0]!.spec).toEqual(er);
    await waitFor(() => expect(view.container.querySelector<HTMLElement>('[data-diagram-fallback]')!.hidden).toBe(true));
    expect(view.container.textContent).toContain('drawn by plugin.dagre');
  });

  it('refuses an invalid spec at the catalog schema with the specific message', () => {
    const { propsSchema } = createDiagramInteractiveRegistry({ registry: empty, providers: createDiagramProviderRegistry({ providers: [] }) }).resolveById({ id: DIAGRAM_COMPONENT_ID })!;
    const result = propsSchema.safeParse({ ...er, edges: [{ id: 'bad', from: 'orders', to: 'ghost' }] });
    expect(result.success).toBe(false);
    expect(result.error!.issues[0]!.message).toBe('Edge "bad" references unknown node "ghost".');
  });
});

describe('diagram provider entries', () => {
  it('shares a lazy resource across loads and retries a rejected initialization', async () => {
    const resource = { mount: () => ({ update() {}, destroy() {} }) };
    const failure = new Error('Temporary diagram initialization failure');
    const load = vi.fn<DiagramProviderEntry<HTMLElement>['load']>()
      .mockRejectedValueOnce(failure).mockResolvedValue(resource);
    const registry = createDiagramProviderRegistry({ providers: [{ id: 'plugin.dagre', kinds: ['diagram'], enabled: true, load }] });
    const entry = registry.resolveById({ id: 'plugin.dagre' })!;
    expect(entry.definition.id).toBe('plugin_dagre');
    expect(load).toHaveBeenCalledTimes(0);
    const first = entry.load({});
    expect(entry.load({})).toBe(first);
    await expect(first).rejects.toBe(failure);
    const retry = entry.load({});
    expect(entry.load({})).toBe(retry);
    await expect(retry).resolves.toBe(resource);
    expect(load.mock.calls).toEqual([[{}], [{}]]);
  });

  it('takes the last registration of a wire id and rejects canonical collisions', () => {
    const registry = createDiagramProviderRegistry({
      providers: [recorder('plugin.dagre', [], false), recorder('plugin.other', []), recorder('plugin.dagre', [])],
    });
    expect(selectDiagramProviders({ registry, spec: er }).map(({ id }) => id)).toEqual(['plugin.other', 'plugin.dagre']);
    expect(() => createDiagramProviderRegistry({ providers: [recorder('plugin.dagre', []), recorder('plugin-dagre', [])] }))
      .toThrow("diagrams provider 'plugin_dagre' is already registered");
  });
});

describe('Diagram host', () => {
  it('updates the vanilla instance and destroys it on unmount', async () => {
    const events: string[] = [];
    const registry = createDiagramProviderRegistry({ providers: [{ id: 'test', kinds: ['diagram'], enabled: true, load: async () => ({ mount: ({ element }) => {
      element.textContent = 'Mounted'; events.push('mount');
      return { update({ spec: next }) { events.push(`update:${next.nodes.length}`); }, destroy() { events.push('destroy'); } };
    } }) }] });
    const view = render(<DiagramHost spec={er} registry={registry} />);
    await waitFor(() => expect(events).toEqual(['mount']));
    view.rerender(<DiagramHost spec={{ ...er, nodes: er.nodes.slice(0, 1), edges: [] }} registry={registry} />);
    await waitFor(() => expect(events).toEqual(['mount', 'update:1']));
    view.unmount();
    expect(events).toEqual(['mount', 'update:1', 'destroy']);
  });
});

describe('real catalog: Diagram', () => {
  const SURFACE_ID = 's1';
  function setUpSurface(components: unknown[]) {
    const catalog = buildA2uiCatalogFromRegistry({ registry: DEFAULT_INTERACTIVE_UI_REGISTRY, catalogId: 'merged' }, { base: createLabCatalog({}) });
    const interpreter = createA2uiInterpreter({ catalog, clock: { nowMs: () => 1_000 }, ids: { next: () => 'fixture-action' } });
    interpreter.applyAgentMessage({ raw: { version: 'v1.0', createSurface: { surfaceId: SURFACE_ID, catalogId: 'merged', components } } });
    return interpreter;
  }

  it('is registered in the default catalog and resolves an A2UI message naming "Diagram"', async () => {
    expect(DEFAULT_INTERACTIVE_UI_REGISTRY.resolveById({ id: DIAGRAM_COMPONENT_ID })).not.toBeNull();
    const interpreter = setUpSurface([{ id: 'root', component: 'Diagram', ...er }]);
    const { container } = render(<A2uiSurfaceRenderer interpreter={interpreter} surfaceId={SURFACE_ID} registry={DEFAULT_INTERACTIVE_UI_REGISTRY} />);
    expect(container.querySelector('.a2ui-placeholder')).toBeNull();
    await waitFor(() => expect(container.querySelector('.jini-diagram-list')).not.toBeNull());
    expect(container.textContent).toContain('customers');
  });

  it('refuses a Diagram whose edge names a missing node, naming that node', () => {
    const catalog = buildA2uiCatalogFromRegistry({ registry: DEFAULT_INTERACTIVE_UI_REGISTRY, catalogId: 'merged' }, { base: createLabCatalog({}) });
    const interpreter = createA2uiInterpreter({ catalog, clock: { nowMs: () => 1_000 }, ids: { next: () => 'fixture-action' } });
    const result = interpreter.applyAgentMessage({ raw: { version: 'v1.0', createSurface: { surfaceId: SURFACE_ID, catalogId: 'merged',
      components: [{ id: 'root', component: 'Diagram', ...er, edges: [{ id: 'bad', from: 'orders', to: 'ghost' }] }] } } });
    const error = result.rendererMessages.find((message): message is Extract<typeof message, { error: unknown }> => 'error' in message);
    expect(error?.error.message).toContain('Edge "bad" references unknown node "ghost".');
  });
});

it('advertises the explicit pin and checks runtime support before drawing', async () => {
  const mounted: { provider: string; spec: DiagramSpec }[] = [];
  const supports = vi.fn().mockReturnValue(false);
  const providers = createDiagramProviderRegistry({ providers: [
    recorder('plugin.disabled', mounted, false),
    recorder('plugin.site', mounted),
    { ...recorder('plugin.explicit', mounted), supports },
  ] });
  const pins = { provider: 'plugin.explicit', siteProvider: 'plugin.site' };
  const entry = createDiagramInteractiveRegistry({ registry: empty, providers }, pins).resolveById({ id: DIAGRAM_COMPONENT_ID })!;
  expect(entry.provider).toBe('plugin.explicit');
  const Component = entry.Component as unknown as ComponentType<DiagramSpec>;
  render(<Component {...er} />);
  await waitFor(() => expect(mounted).toEqual([{ provider: 'plugin.site', spec: er }]));
  expect(supports).toHaveBeenCalledWith({ spec: er });
});
