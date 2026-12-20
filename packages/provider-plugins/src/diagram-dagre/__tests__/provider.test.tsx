import './dom-setup.js';
import * as React from 'react';
import { describe, expect, it } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import type { DiagramSpec } from '@jini-ai/core/contracts/diagrams';
import { DEFAULT_INTERACTIVE_UI_REGISTRY } from '@jini-ai/ui/interactive-ui';
import { createDiagramProviderRegistry } from '@jini-ai/ui/diagrams';
import { mountDiagram } from '@jini-ai/ui/diagrams/browser';
import { createDiagramInteractiveRegistry } from '@jini-ai/ui/diagrams/react';
import { DAGRE_KINDS, DAGRE_PROVIDER_ID, mount, supportsDagreSpec } from '../client/provider.js';

const er: DiagramSpec = {
  direction: 'right',
  nodes: [
    { id: 'customers', title: 'customers', rows: [{ id: 'id', label: 'id', badge: 'PK' }, { id: 'email', label: 'email', detail: 'text' }] },
    { id: 'orders', title: 'orders', rows: [{ id: 'id', label: 'id', badge: 'PK' }, { id: 'customer_id', label: 'customer_id', badge: 'FK' }] },
  ],
  edges: [{ id: 'belongs', from: 'orders', to: 'customers', fromRow: 'customer_id', toRow: 'id', label: 'belongs to' }],
};

describe('layered diagram artifact through the neutral UI host', () => {
  it('draws real SVG for the Diagram catalog entry', async () => {
    const providers = createDiagramProviderRegistry({ providers: [
      { id: DAGRE_PROVIDER_ID, kinds: DAGRE_KINDS, enabled: true, supports: supportsDagreSpec, load: async () => ({ mount }) },
    ] });
    const snapshot = createDiagramInteractiveRegistry({ registry: DEFAULT_INTERACTIVE_UI_REGISTRY, providers });
    const entry = snapshot.resolveById({ id: 'Diagram' })!;
    expect(entry.provider).toBe(DAGRE_PROVIDER_ID);
    const { container } = render(<entry.Component nodes={er.nodes} edges={er.edges} direction="right" />);
    await waitFor(() => expect(container.querySelector('svg.jini-diagram-svg')).not.toBeNull());
    const svg = container.querySelector('svg.jini-diagram-svg')!;
    const nodes = svg.querySelectorAll('[data-diagram-node-id]');
    expect(nodes).toHaveLength(2);
    expect(Array.from(nodes, (node) => node.getAttribute('data-diagram-node-id')).sort()).toEqual(['customers', 'orders']);
    expect(container.querySelector('.jini-diagram-list')!.parentElement!.hidden).toBe(true);
    expect(container.querySelector('[data-diagram-edge-id="belongs"]')).not.toBeNull();
    expect(container.querySelector('.jini-diagram-fit')).not.toBeNull();
  });

  it('renders the accessible list when no provider is enabled', async () => {
    const entry = createDiagramInteractiveRegistry({ registry: DEFAULT_INTERACTIVE_UI_REGISTRY, providers: createDiagramProviderRegistry({ providers: [] }) }).resolveById({ id: 'Diagram' })!;
    const { container } = render(<entry.Component nodes={er.nodes} edges={er.edges} />);
    await waitFor(() => expect(container.querySelector('.jini-diagram-list')).not.toBeNull());
    expect(container.textContent).toContain('customers');
    expect(container.textContent).toContain('orders[customer_id] → customers[id] (belongs to)');
  });
});

it('keeps the node and edge fallback usable when Dagre reports a coded draw failure', async () => {
  const element = document.createElement('div');
  const cause = new Error('Diagram theme tokens are unavailable');
  const errors: unknown[] = [];
  const registry = createDiagramProviderRegistry({ providers: [{
    id: DAGRE_PROVIDER_ID, kinds: DAGRE_KINDS, enabled: true, supports: supportsDagreSpec,
    load: async () => ({
      mount: (input, options) => mount({ ...input, applyTheme: () => { throw cause; } }, options),
    }),
  }] });
  const diagram = mountDiagram({ element, spec: er, registry }, {
    onProviderError: error => errors.push(error),
  });
  await diagram.ready;
  const message = 'Dagre could not draw the diagram: Diagram theme tokens are unavailable';
  expect(errors).toEqual([{
    provider: DAGRE_PROVIDER_ID,
    error: expect.objectContaining({
      code: 'DIAGRAM_DRAW_FAILED', message,
      cause: expect.objectContaining({ cause }),
    }),
  }]);
  const fallback = element.querySelector<HTMLElement>('[data-diagram-fallback]')!;
  expect(fallback.hidden).toBe(false);
  expect(fallback.querySelector('[data-diagram-failure]')!.textContent).toContain(message);
  expect(fallback.querySelectorAll('.jini-diagram-list-nodes > li')).toHaveLength(2);
  expect(fallback.querySelector('.jini-diagram-list-edges > li')!.textContent).toBe('orders[customer_id] → customers[id] (belongs to)');
  expect(element.querySelector('[data-diagram-renderer]')!.children).toHaveLength(0);
  diagram.destroy();
});
