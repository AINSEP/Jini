import { describe, expect, it } from 'vitest';
import type { DiagramSpec } from '@jini-ai/core/contracts/diagrams';
import { layoutDiagram } from '../layout.js';

const er: DiagramSpec = {
  direction: 'right',
  nodes: [
    { id: 'customers', title: 'customers', subtitle: 'People who buy', rows: [{ id: 'id', label: 'id', badge: 'PK' }, { id: 'email', label: 'email' }] },
    { id: 'orders', title: 'orders', rows: [{ id: 'id', label: 'id', badge: 'PK' }, { id: 'customer_id', label: 'customer_id', badge: 'FK' }] },
  ],
  edges: [{ id: 'belongs', from: 'orders', to: 'customers', fromRow: 'customer_id', toRow: 'id', label: 'belongs to' }],
};

const nodeIn = (spec: DiagramSpec, id: string) => layoutDiagram({ spec }).nodes.find((node) => node.id === id)!;

describe('layoutDiagram', () => {
  it('is deterministic: the same spec always gives the same positions', () => {
    expect(layoutDiagram({ spec: er })).toEqual(layoutDiagram({ spec: er }));
    const reordered: DiagramSpec = { ...er, nodes: [...er.nodes].reverse() };
    // Order still changes placement (declaration order is the initial ordering), but never run to run.
    expect(layoutDiagram({ spec: reordered })).toEqual(layoutDiagram({ spec: reordered }));
  });

  it('lays out 300 nodes without errors and keeps every coordinate finite', () => {
    const nodes = Array.from({ length: 300 }, (_, index) => ({ id: `n${index}`, title: `Table ${index}`, rows: [{ id: 'id', label: 'id' }] }));
    const edges = nodes.slice(1).map((node, index) => ({ from: nodes[index]!.id, to: node.id }));
    const layout = layoutDiagram({ spec: { nodes, edges } });
    expect(layout.nodes).toHaveLength(300);
    expect(layout.edges).toHaveLength(299);
    for (const node of layout.nodes) {
      expect([node.x, node.y, node.width, node.height].every(Number.isFinite)).toBe(true);
    }
    expect(layout.width).toBeGreaterThan(0);
    expect(layout.height).toBeGreaterThan(0);
  });

  it('ends a row-anchored edge at each row’s y', () => {
    const layout = layoutDiagram({ spec: er });
    const edge = layout.edges[0]!;
    const orders = layout.nodes.find(({ id }) => id === 'orders')!;
    const customers = layout.nodes.find(({ id }) => id === 'customers')!;
    expect(edge.points[0]!.y).toBe(orders.rows.find(({ id }) => id === 'customer_id')!.y);
    expect(edge.points.at(-1)!.y).toBe(customers.rows.find(({ id }) => id === 'id')!.y);
    // Unanchored edges keep the box's vertical center.
    expect(layout.edges).toHaveLength(1);
  });

  it('reads direction right as left-to-right ranks and down as top-to-bottom', () => {
    const chain: DiagramSpec = { nodes: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }], edges: [{ from: 'a', to: 'b' }] };
    const right = layoutDiagram({ spec: { ...chain, direction: 'right' } });
    const down = layoutDiagram({ spec: { ...chain, direction: 'down' } });
    const [rightA, rightB] = [right.nodes[0]!, right.nodes[1]!];
    const [downA, downB] = [down.nodes[0]!, down.nodes[1]!];
    expect(rightB.x).toBeGreaterThan(rightA.x);
    expect(rightB.y).toBe(rightA.y);
    expect(downB.y).toBeGreaterThan(downA.y);
    expect(downB.x).toBe(downA.x);
  });

  it('routes an edge between the facing sides of its boxes', () => {
    const layout = layoutDiagram({ spec: er });
    const edge = layout.edges[0]!;
    const orders = nodeIn(er, 'orders');
    const customers = nodeIn(er, 'customers');
    expect(edge.points[0]!.x).toBe(orders.x + orders.width);
    expect(edge.points.at(-1)!.x).toBe(customers.x);
    expect(edge.label).toBe('belongs to');
  });

  it('stays total when an edge names an unknown node (the validator is the gate)', () => {
    const layout = layoutDiagram({ spec: { nodes: [{ id: 'a', title: 'A' }], edges: [{ from: 'a', to: 'ghost' }] } });
    expect(layout.edges).toEqual([]);
    expect(layout.nodes).toHaveLength(1);
  });
});
