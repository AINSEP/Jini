import { expect, it } from 'vitest';
import type { DiagramSpec } from '@jini-ai/core/contracts/diagrams';
import { DAGRE_KINDS, DAGRE_PROVIDER_ID, supportsDagreSpec } from '../descriptor.js';

const base: DiagramSpec = {
  nodes: [{ id: 'a', title: 'A', rows: [{ id: 'id', label: 'id' }] }, { id: 'b', title: 'B' }],
  edges: [{ id: 'ab', from: 'a', to: 'b', fromRow: 'id' }],
};

it('declares its provider id and the diagram shapes it draws', () => {
  expect(DAGRE_PROVIDER_ID).toBe('plugin.dagre');
  expect(DAGRE_KINDS).toContain('er');
  expect(DAGRE_KINDS).toContain('flowchart');
});

it('admits any structurally valid spec, including one with no edges', () => {
  expect(supportsDagreSpec({ spec: base })).toBe(true);
  expect(supportsDagreSpec({ spec: { nodes: base.nodes, edges: [] } })).toBe(true);
});

it('declines a dangling edge or a duplicate id so the host can try its fallback', () => {
  expect(supportsDagreSpec({ spec: { ...base, edges: [{ from: 'a', to: 'ghost' }] } })).toBe(false);
  expect(supportsDagreSpec({ spec: { ...base, nodes: [...base.nodes, { id: 'a', title: 'again' }] } })).toBe(false);
  expect(supportsDagreSpec({ spec: { ...base, edges: [{ from: 'a', to: 'b', fromRow: 'missing' }] } })).toBe(false);
});

it('never declines on size: 300 nodes and 299 edges are admitted', () => {
  const nodes = Array.from({ length: 300 }, (_, index) => ({ id: `n${index}`, title: `N${index}` }));
  const edges = nodes.slice(1).map((node, index) => ({ from: nodes[index]!.id, to: node.id }));
  expect(supportsDagreSpec({ spec: { nodes, edges } })).toBe(true);
});
