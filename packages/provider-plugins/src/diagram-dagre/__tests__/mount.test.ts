import './dom-setup.js';
import { describe, expect, it } from 'vitest';
import type { DiagramSpec } from '@jini-ai/core/contracts/diagrams';
import { applyDiagramTheme } from '@jini-ai/ui/diagrams/browser';
import { mount as providerMount, UnsupportedDiagramSpecError } from '../client/provider.js';

/** The host binds the UI's real theme applier through the mount input; tests do the same. */
const mount = (input: Omit<Parameters<typeof providerMount>[0], 'applyTheme'>, options?: Parameters<typeof providerMount>[1]) =>
  providerMount({ applyTheme: applyDiagramTheme, ...input }, options);

const spec: DiagramSpec = {
  direction: 'right',
  nodes: [
    { id: 'customers', title: 'customers', rows: [{ id: 'id', label: 'id', detail: 'uuid', badge: 'PK' }] },
    { id: 'orders', title: 'orders', tone: 'warning', rows: [{ id: 'id', label: 'id' }, { id: 'customer_id', label: 'customer_id', badge: 'FK' }] },
  ],
  edges: [{ id: 'belongs', from: 'orders', to: 'customers', fromRow: 'customer_id', toRow: 'id', label: 'belongs to', style: 'dashed' }],
};

function host(): HTMLElement {
  const element = document.createElement('div'); document.body.append(element); return element;
}

const viewportOf = (element: HTMLElement) => element.querySelector('.jini-diagram-viewport')!;
const transformOf = (element: HTMLElement) => viewportOf(element).getAttribute('transform');

describe('diagram vanilla lifecycle', () => {
  it('draws themed SVG boxes with title and row anchors, and routed edges with labels', () => {
    const element = host();
    const instance = mount({ element, spec, theme: { mode: 'light' } });
    expect(element.querySelector('svg')).not.toBeNull();
    expect(element.querySelectorAll('[data-diagram-node-id]')).toHaveLength(2);
    expect(element.querySelector('[data-diagram-node-id="customers"] [data-diagram-row-id="id"]')).not.toBeNull();
    expect(element.querySelector('[data-diagram-node-id="orders"]')!.getAttribute('data-diagram-tone')).toBe('warning');
    const edge = element.querySelector('[data-diagram-edge-id="belongs"]')!;
    expect(edge.querySelector('.jini-diagram-edge-line')!.getAttribute('stroke-dasharray')).toBe('6 4');
    expect(edge.querySelector('.jini-diagram-edge-label')!.textContent).toContain('belongs to');
    expect(edge.querySelectorAll('.jini-diagram-arrow')).toHaveLength(1);
    expect(element.querySelectorAll('text').length).toBeGreaterThan(0);
    instance.destroy({});
  });

  it('renders a 300-node spec without errors', () => {
    const element = host();
    const nodes = Array.from({ length: 300 }, (_, index) => ({ id: `n${index}`, title: `Table ${index}`, rows: [{ id: 'id', label: 'id' }] }));
    const edges = nodes.slice(1).map((node, index) => ({ from: nodes[index]!.id, to: node.id }));
    const instance = mount({ element, spec: { nodes, edges }, theme: { mode: 'light' } });
    expect(element.querySelectorAll('[data-diagram-node-id]')).toHaveLength(300);
    expect(element.querySelectorAll('[data-diagram-edge-id]')).toHaveLength(299);
    instance.destroy({});
  });

  it('zooms at the wheel, pans on drag and returns to the fitted view with the button', () => {
    const element = host();
    const instance = mount({ element, spec, theme: { mode: 'light' } });
    const svg = element.querySelector('svg')!;
    expect(transformOf(element)).toBe('translate(0 0) scale(1)');

    svg.dispatchEvent(new MouseEvent('pointerdown', { clientX: 0, clientY: 0, button: 0, bubbles: true }));
    svg.dispatchEvent(new MouseEvent('pointermove', { clientX: 40, clientY: 25, bubbles: true }));
    expect(transformOf(element)).toBe('translate(40 25) scale(1)');
    svg.dispatchEvent(new MouseEvent('pointerup', { clientX: 40, clientY: 25, bubbles: true }));
    const afterDrag = transformOf(element);
    svg.dispatchEvent(new MouseEvent('pointermove', { clientX: 80, clientY: 80, bubbles: true }));
    expect(transformOf(element)).toBe(afterDrag);

    element.querySelector<HTMLButtonElement>('.jini-diagram-fit')!.click();
    expect(transformOf(element)).toBe('translate(0 0) scale(1)');

    svg.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: 10, clientY: 10, bubbles: true, cancelable: true }));
    expect(transformOf(element)).not.toBe('translate(0 0) scale(1)');
    expect(transformOf(element)).toMatch(/scale\(1\.1/);
    instance.destroy({});
  });

  it('applies the theme through the applier the host passed in the mount input, on mount and update', () => {
    const element = host(); const calls: unknown[] = [];
    const applyTheme = (input: { element: HTMLElement; theme: { mode: string } }) => { calls.push([input.element === element, input.theme.mode]); };
    const instance = providerMount({ element, spec, theme: { mode: 'light' }, applyTheme });
    instance.update({ spec, theme: { mode: 'dark' } });
    expect(calls).toEqual([[true, 'light'], [true, 'dark']]);
    instance.destroy({});
  });

  it('applies the theme mode and diagram tokens to its element on mount and update', () => {
    const element = host();
    const instance = mount({ element, spec, theme: { mode: 'light', tokens: { '--jini-diagram-accent': '#f80' } } });
    expect(element.dataset.diagramTheme).toBe('light');
    expect(element.style.getPropertyValue('--jini-diagram-accent')).toBe('#f80');
    instance.update({ spec, theme: { mode: 'dark' } });
    expect(element.dataset.diagramTheme).toBe('dark');
    expect(element.style.getPropertyValue('--jini-diagram-accent')).toBe('');
    instance.destroy({});
  });

  it('redraws on update and drops nodes that left the spec', () => {
    const element = host();
    const instance = mount({ element, spec, theme: { mode: 'light' } });
    instance.update({ spec: { ...spec, nodes: spec.nodes.slice(0, 1), edges: [] }, theme: { mode: 'light' } });
    expect(element.querySelectorAll('[data-diagram-node-id]')).toHaveLength(1);
    expect(element.querySelectorAll('[data-diagram-edge-id]')).toHaveLength(0);
    instance.destroy({});
  });

  it('refuses an invalid spec at mount (leaving nothing behind) and at update (keeping the drawing)', () => {
    const element = host();
    const dangling: DiagramSpec = { ...spec, edges: [{ id: 'bad', from: 'orders', to: 'ghost' }] };
    expect(() => mount({ element, spec: dangling, theme: { mode: 'light' } }))
      .toThrow(new UnsupportedDiagramSpecError('Edge "bad" references unknown node "ghost".', 'edges.bad'));
    expect(() => mount({ element, spec: dangling, theme: { mode: 'light' } })).toThrow(expect.objectContaining({
      code: 'DIAGRAM_PROVIDER_UNSUPPORTED_SPEC', path: 'edges.bad',
      message: 'Unsupported diagram specification: Edge "bad" references unknown node "ghost".',
    }));
    expect(element.children).toHaveLength(0);
    const instance = mount({ element, spec, theme: { mode: 'light' } });
    expect(() => instance.update({ spec: dangling, theme: { mode: 'light' } })).toThrow('Edge "bad" references unknown node "ghost".');
    expect(element.querySelectorAll('[data-diagram-node-id]')).toHaveLength(2);
    instance.destroy({});
  });

  it('empties its element on destroy, is idempotent and ignores later updates', () => {
    const element = host();
    const instance = mount({ element, spec, theme: { mode: 'light' } });
    instance.destroy({});
    instance.destroy({});
    expect(element.children).toHaveLength(0);
    instance.update({ spec, theme: { mode: 'dark' } });
    expect(element.children).toHaveLength(0);
    expect(element.dataset.diagramTheme).toBe('light');
  });
});

it('lays out the diagram only once on the first draw', () => {
  const element = host();
  let layoutCalls = 0;
  const next: DiagramSpec = {
    get direction(): 'right' { layoutCalls++; return 'right'; },
    nodes: spec.nodes,
    edges: spec.edges,
  };
  const instance = mount({ element, spec: next, theme: { mode: 'light' } });
  expect(layoutCalls).toBe(1);
  expect(element.querySelectorAll('[data-diagram-node-id]')).toHaveLength(2);
  instance.destroy({});
});

it('can discard a scheduled first draw when the diagram is destroyed', async () => {
  const element = host();
  let layouts = 0;
  const next: DiagramSpec = {
    get direction(): 'right' { layouts++; return 'right'; },
    nodes: Array.from({ length: 1025 }, (_, index) => ({ id: String(index), title: 'Table' })),
    edges: [],
  };
  const instance = mount({ element, spec: next, theme: { mode: 'light' } });
  instance.destroy({});
  await instance.ready;
  expect(layouts).toBe(0);
  expect(element.children).toHaveLength(0);
});

it('reports a coded, specific invalid diagram error', () => {
  const element = host();
  const next = { ...spec, edges: [{ from: 'orders', to: 'missing' }] };
  expect(() => mount({ element, spec: next, theme: { mode: 'light' } })).toThrow(expect.objectContaining({
    code: 'DIAGRAM_PROVIDER_UNSUPPORTED_SPEC',
    path: 'edges.orders->missing',
    message: 'Unsupported diagram specification: Edge "orders->missing" references unknown node "missing".',
  }));
  expect(element.children).toHaveLength(0);
});

it('keeps the newest draw when an update supersedes scheduled work', async () => {
  const element = host();
  let layouts = 0;
  const next: DiagramSpec = {
    get direction(): 'right' { layouts++; return 'right'; },
    nodes: Array.from({ length: 1025 }, (_, index) => ({ id: String(index), title: 'Table' })),
    edges: [],
  };
  const instance = mount({ element, spec: next, theme: { mode: 'light' } });
  await instance.update({ spec, theme: { mode: 'dark' } });
  await instance.ready;
  expect(layouts).toBe(0);
  expect(element.querySelectorAll('[data-diagram-node-id]')).toHaveLength(2);
  expect(element.dataset.diagramTheme).toBe('dark');
  instance.destroy({});
});
