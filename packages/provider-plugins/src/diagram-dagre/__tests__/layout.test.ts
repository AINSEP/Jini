import { describe, expect, it, vi } from 'vitest';
import type { DiagramSpec } from '@jini-ai/core/contracts/diagrams';
import { layoutDiagram, nextDiagramRank, rankBoxPlacement } from '../layout.js';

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

  it('uncrosses reversed connections using positions in the neighboring rank', () => {
    const nodes = ['a', 'b', 'c', 'd'].map((id) => ({ id, title: id }));
    const edges = [{ from: 'a', to: 'd' }, { from: 'b', to: 'c' }];
    const layout = layoutDiagram({ spec: { nodes, edges } });
    const [first, second] = [layout.edges[0]!, layout.edges[1]!];
    expect(first.points[0]!.y).toBeLessThan(second.points[0]!.y);
    expect(first.points.at(-1)!.y).toBeLessThan(second.points.at(-1)!.y);
  });

  it('places both downward arrow tips on the facing box boundaries', () => {
    const layout = layoutDiagram({ spec: {
      direction: 'down', nodes: er.nodes, edges: [{ from: 'orders', to: 'customers', arrow: 'both' }],
    } });
    const [target, source] = [layout.nodes[0]!, layout.nodes[1]!];
    const { points } = layout.edges[0]!;
    expect(points[0]).toEqual({ x: source.x + source.width / 2, y: source.y + source.height });
    expect(points.at(-1)).toEqual({ x: target.x + target.width / 2, y: target.y });
    expect(points[1]!.y).toBeGreaterThan(source.y + source.height);
    expect(points.at(-2)!.y).toBeLessThan(target.y);
  });

  it('connects downward row anchors through the gutters outside both boxes', () => {
    const layout = layoutDiagram({ spec: { ...er, direction: 'down' } });
    const [target, source] = [layout.nodes[0]!, layout.nodes[1]!];
    const { points } = layout.edges[0]!;
    expect(points[0]).toEqual({ x: source.x + source.width, y: source.rows[1]!.y });
    expect(points[1]!.x).toBeGreaterThan(source.x + source.width);
    expect(points.at(-1)).toEqual({ x: target.x, y: target.rows[0]!.y });
    expect(points.at(-2)!.x).toBeLessThan(target.x);
  });

  it.each(['right', 'down'] as const)('keeps cycle and self-loop detours inside the %s viewport', (direction) => {
    const nodes = ['a', 'b'].map((id) => ({ id, title: id }));
    const edges = [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }, { from: 'a', to: 'a' }];
    const layout = layoutDiagram({ spec: { direction, nodes, edges } });
    expect(layout.edges).toHaveLength(3);
    const last = layout.nodes[1]!;
    for (const { points } of layout.edges) {
      expect(points.some(({ x, y }) => direction === 'right' ? y > last.y + last.height : x > last.x + last.width)).toBe(true);
      for (const { x, y } of points) {
        expect(x).toBeGreaterThan(0);
        expect(y).toBeGreaterThan(0);
        expect(x).toBeLessThan(layout.width);
        expect(y).toBeLessThan(layout.height);
      }
    }
  });

  it.each(['right', 'down'] as const)('routes a labeled shortcut around the middle box in the %s layout', (direction) => {
    const nodes = ['a', 'b', 'c'].map((id) => ({ id, title: id }));
    const edges = [
      { from: 'a', to: 'b' }, { from: 'b', to: 'c' },
      { id: 'shortcut', from: 'a', to: 'c', label: 'Direct connection' },
    ];
    const layout = layoutDiagram({ spec: { direction, nodes, edges } });
    const middle = layout.nodes[1]!;
    const { points, labelPoint } = layout.edges.find(({ id }) => id === 'shortcut')!;
    const segments = points.slice(1).map((end, index) => [points[index]!, end] as const);
    for (const [start, end] of segments) {
      expect(start.x === end.x || start.y === end.y).toBe(true);
      const overlapsX = Math.min(start.x, end.x) <= middle.x + middle.width && Math.max(start.x, end.x) >= middle.x;
      const overlapsY = Math.min(start.y, end.y) <= middle.y + middle.height && Math.max(start.y, end.y) >= middle.y;
      expect(overlapsX && overlapsY).toBe(false);
    }
    expect(segments.some(([start, end]) =>
      labelPoint.x === (start.x + end.x) / 2 && labelPoint.y === (start.y + end.y) / 2,
    )).toBe(true);
    const labelHalfWidth = ('Direct connection'.length * 6.2 + 10) / 2;
    const labelOverlapsX = labelPoint.x - labelHalfWidth <= middle.x + middle.width && labelPoint.x + labelHalfWidth >= middle.x;
    const labelOverlapsY = labelPoint.y - 9 <= middle.y + middle.height && labelPoint.y + 9 >= middle.y;
    expect(labelOverlapsX && labelOverlapsY).toBe(false);
    expect(labelPoint.x + labelHalfWidth).toBeLessThan(layout.width);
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

it('keeps the greatest rank from any predecessor', () => {
  expect(nextDiagramRank(4, 1)).toBe(4);
  expect(nextDiagramRank(1, 4)).toBe(5);
  expect(nextDiagramRank(undefined, undefined)).toBe(1);
});

it('centers rank boxes and advances across the appropriate axis', () => {
  const dimensions = { width: 60, height: 40, flow: 20, cross: 15, thickness: 100 };
  expect(rankBoxPlacement({ ...dimensions, direction: 'right' })).toEqual({ x: 40, y: 15, crossAdvance: 64 });
  expect(rankBoxPlacement({ ...dimensions, direction: 'down' })).toEqual({ x: 15, y: 50, crossAdvance: 84 });
});

it('reads row identities in proportion to rows and preserves the last row anchor', () => {
  function measure(count: number) {
    let reads = 0;
    const rows = Array.from({ length: count }, (_, index) => ({
      get id() { reads++; return String(index); },
      label: 'Column',
    }));
    const nodes = [{ id: 'a', title: 'A', rows }, { id: 'b', title: 'B' }];
    const edges = rows.map(() => ({ from: 'a', to: 'b', fromRow: String(count - 1) }));
    const find = Array.prototype.find;
    let coordinateSearches = 0;
    const spy = vi.spyOn(Array.prototype, 'find').mockImplementation(function (this: unknown[], predicate, receiver) {
      // Count searches of layout rows while leaving unrelated array searches alone.
      if ((this[0] as { y?: number } | undefined)?.y !== undefined) coordinateSearches++;
      return find.call(this, predicate, receiver);
    });
    const layout = (() => {
      try { return layoutDiagram({ spec: { nodes, edges } }); }
      finally { spy.mockRestore(); }
    })();
    expect(coordinateSearches).toBe(0);
    expect(layout.edges.map(({ points }) => points[0]!.y))
      .toEqual(Array(count).fill(layout.nodes[0]!.rows.at(-1)!.y));
    return reads;
  }

  expect(measure(64)).toBe(2 * measure(32));
});
