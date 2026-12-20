import { describe, expect, it } from 'vitest';
import { diagramSpecError, hasMissingDiagramRow, validateDiagramSpec, type DiagramSpec } from '../diagrams.js';

const er: DiagramSpec = {
  direction: 'right',
  nodes: [
    { id: 'customers', title: 'customers', rows: [{ id: 'id', label: 'id', badge: 'PK' }, { id: 'email', label: 'email' }] },
    { id: 'orders', title: 'orders', rows: [{ id: 'id', label: 'id', badge: 'PK' }, { id: 'customer_id', label: 'customer_id', badge: 'FK' }] },
  ],
  edges: [{ id: 'orders-customer', from: 'orders', to: 'customers', fromRow: 'customer_id', toRow: 'id', label: 'belongs to' }],
};

describe('validateDiagramSpec', () => {
  it('accepts a well-formed ER diagram with row-anchored edges', () => {
    expect(validateDiagramSpec({ spec: er })).toEqual([]);
    expect(diagramSpecError({ spec: er })).toBeUndefined();
  });

  it('names the unknown node an edge references', () => {
    const spec: DiagramSpec = { ...er, edges: [{ id: 'dangling', from: 'orders', to: 'invoices' }] };
    expect(validateDiagramSpec({ spec }).map(({ message }) => message))
      .toEqual(['Edge "dangling" references unknown node "invoices".']);
    expect(diagramSpecError({ spec })).toBe('Edge "dangling" references unknown node "invoices".');
  });

  it('names an unknown source node as well as an unknown target', () => {
    const spec: DiagramSpec = { ...er, edges: [{ from: 'ghost', to: 'orders' }] };
    expect(validateDiagramSpec({ spec }).map(({ message }) => message))
      .toEqual(['Edge "ghost->orders" references unknown node "ghost".']);
  });

  it('names the unknown row anchor on either end', () => {
    const spec: DiagramSpec = {
      ...er,
      edges: [
        { id: 'bad-from', from: 'orders', to: 'customers', fromRow: 'total' },
        { id: 'bad-to', from: 'orders', to: 'customers', toRow: 'phone' },
      ],
    };
    expect(validateDiagramSpec({ spec }).map(({ message }) => message)).toEqual([
      'Edge "bad-from" fromRow "total" is not a row of node "orders".',
      'Edge "bad-to" toRow "phone" is not a row of node "customers".',
    ]);
  });

  it('reports duplicate node, edge and row ids', () => {
    const spec: DiagramSpec = {
      nodes: [
        { id: 'a', title: 'A', rows: [{ id: 'x', label: 'x' }, { id: 'x', label: 'again' }] },
        { id: 'a', title: 'A again' },
      ],
      edges: [
        { id: 'e', from: 'a', to: 'a' },
        { id: 'e', from: 'a', to: 'a' },
      ],
    };
    expect(validateDiagramSpec({ spec }).map(({ message }) => message)).toEqual([
      'Row id "x" is used twice in node "a".',
      'Node id "a" is used twice.',
      'Edge id "e" is used twice.',
    ]);
  });

  it('imposes no count caps on nodes, edges or rows', () => {
    const nodes = Array.from({ length: 300 }, (_, index) => ({
      id: `table_${index}`,
      title: `table_${index}`,
      rows: Array.from({ length: 12 }, (_, row) => ({ id: `column_${row}`, label: `column_${row}` })),
    }));
    const edges = nodes.slice(1).map((node, index) => ({ id: `fk_${index}`, from: node.id, to: nodes[index]!.id, fromRow: 'column_0', toRow: 'column_0' }));
    expect(validateDiagramSpec({ spec: { nodes, edges } })).toEqual([]);
  });

  it('keeps an edge without its own id addressable by its endpoints', () => {
    const spec: DiagramSpec = { nodes: [{ id: 'a', title: 'A' }], edges: [{ from: 'a', to: 'missing' }] };
    expect(validateDiagramSpec({ spec }).map(({ message }) => message)).toEqual(['Edge "a->missing" references unknown node "missing".']);
  });
});

it('checks row IDs only for known endpoints naming a row', () => {
  const node = { id: 'n', title: 'N', rows: [{ id: 'r', label: 'R' }] };
  expect(hasMissingDiagramRow(node, 'r')).toBe(false);
  expect(hasMissingDiagramRow(node, '')).toBe(true);
  expect(hasMissingDiagramRow({ id: 'n', title: 'N' }, 'r')).toBe(true);
  expect(hasMissingDiagramRow(node, undefined)).toBe(false);
  expect(hasMissingDiagramRow(undefined, 'r')).toBe(false);
});

it('indexes row identities independently of the number of references', () => {
  function readsFor(count: number): number {
    let reads = 0;
    const rows = Array.from({ length: count }, (_, index) => ({
      get id() { reads++; return String(index); },
      label: 'Column',
    }));
    const nodes = [{ id: 'table', title: 'Table', rows }];
    const edges = rows.map((_, index) => ({ from: 'table', to: 'table', toRow: String(index) }));
    expect(validateDiagramSpec({ spec: { nodes, edges } })).toEqual([]);
    return reads;
  }

  expect(readsFor(64)).toBe(2 * readsFor(32));
});
