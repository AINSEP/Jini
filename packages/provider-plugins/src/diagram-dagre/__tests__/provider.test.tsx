import './dom-setup.js';
import { describe, expect, it } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import type { DiagramSpec } from '@jini-ai/core/contracts/diagrams';
import { DEFAULT_INTERACTIVE_UI_REGISTRY } from '@jini-ai/ui/interactive-ui';
import { createDiagramProviderRegistry } from '@jini-ai/ui/diagrams';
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
    expect(container.querySelectorAll('[data-diagram-node-id]')).toHaveLength(2);
    expect(container.querySelector('[data-diagram-edge-id="belongs"]')).not.toBeNull();
    expect(container.querySelector('.jini-diagram-fit')).not.toBeNull();
  });

  it('renders the accessible list when no provider is enabled', async () => {
    const entry = createDiagramInteractiveRegistry({ registry: DEFAULT_INTERACTIVE_UI_REGISTRY, providers: createDiagramProviderRegistry({ providers: [] }) }).resolveById({ id: 'Diagram' })!;
    const { container } = render(<entry.Component nodes={er.nodes} edges={er.edges} />);
    await waitFor(() => expect(container.querySelector('.jini-diagram-list')).not.toBeNull());
    expect(container.textContent).toContain('customers');
    expect(container.textContent).toContain('orders → customers (belongs to)');
  });
});
