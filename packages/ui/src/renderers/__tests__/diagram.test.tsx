import { describe, expect, it } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import type { ComponentType } from 'react';
import { z } from 'zod/v3';
import type { DiagramSpec } from '@jini-ai/core/contracts/diagrams';
import { ArtifactView } from '../react/components/ArtifactView.js';
import { RendererRegistry } from '../registry.js';
import { diagramArtifactSchemaMessage } from '../../features/diagrams/contract.js';
import { createDiagramArtifactRenderer, diagramArtifactRenderer, parseDiagramArtifact } from '../diagram.js';
import type { ArtifactFile, ArtifactManifest } from '../types.js';
import { InteractiveUiRegistry } from '../../features/interactive-ui/registry.js';

const diagramManifest: ArtifactManifest = { version: 1, kind: 'diagram', title: 'ER map', entry: 'er.diagram.json', renderer: 'diagram', exports: [] };
const registry = new RendererRegistry({ renderers: [
  { id: 'diagram', supportsStreaming: false, canRender: ({ file }) => file.name.endsWith('.diagram.json') },
] });
const spec = { nodes: [{ id: 'customers', title: 'customers' }, { id: 'orders', title: 'orders' }], edges: [{ from: 'orders', to: 'customers' }] };
const file = (content?: string): ArtifactFile => ({
  name: 'er.diagram.json', kind: 'text', ...(content === undefined ? {} : { content }), manifest: diagramManifest,
});

describe('parseDiagramArtifact', () => {
  it('accepts a DiagramSpec', () => {
    expect(parseDiagramArtifact({ content: JSON.stringify(spec) })).toEqual({ ok: true, spec });
  });

  it('reports an empty artifact instead of rendering nothing', () => {
    expect(parseDiagramArtifact({ content: undefined })).toEqual({ ok: false, code: 'DIAGRAM_ARTIFACT_EMPTY', message: 'The diagram artifact is empty.' });
    expect(parseDiagramArtifact({ content: '  ' })).toEqual({ ok: false, code: 'DIAGRAM_ARTIFACT_EMPTY', message: 'The diagram artifact is empty.' });
  });

  it('names invalid JSON', () => {
    const result = parseDiagramArtifact({ content: '{' });
    expect(result).toMatchObject({ ok: false, code: 'DIAGRAM_ARTIFACT_INVALID_JSON', cause: expect.any(SyntaxError) });
    expect(!result.ok && result.message).toMatch(/^The diagram artifact is not valid JSON: /);
  });

  it('names the schema path that is wrong', () => {
    const result = parseDiagramArtifact({ content: JSON.stringify({ ...spec, direction: 'sideways' }) });
    expect(!result.ok && result.message).toContain('at "direction"');
    expect(result).toMatchObject({ ok: false, code: 'DIAGRAM_ARTIFACT_INVALID_SHAPE', path: 'direction', cause: expect.any(z.ZodError) });
  });

  it('names a dangling node id', () => {
    const result = parseDiagramArtifact({ content: JSON.stringify({ ...spec, edges: [{ id: 'bad', from: 'orders', to: 'ghost' }] }) });
    expect(result).toEqual({ ok: false, code: 'DIAGRAM_ARTIFACT_INVALID_REFERENCE', path: 'edges.bad',
      message: 'The diagram artifact is invalid at "edges.bad": Edge "bad" references unknown node "ghost".' });
  });
});

describe('diagramArtifactRenderer', () => {
  it('renders a .diagram.json artifact through the Diagram component (list fallback with no provider)', async () => {
    const view = render(<ArtifactView file={file(JSON.stringify(spec))} registry={registry} slots={{ renderers: { diagram: diagramArtifactRenderer } }} />);
    await waitFor(() => expect(view.container.querySelector('.jini-diagram-list')).not.toBeNull());
    expect(view.container.textContent).toContain('customers');
    expect(view.container.textContent).toContain('orders → customers');
  });

  it('shows the specific parse error instead of a blank artifact', () => {
    const view = render(<ArtifactView file={file('not json')} registry={registry} slots={{ renderers: { diagram: diagramArtifactRenderer } }} />);
    expect(view.getByRole('status').getAttribute('data-error-code')).toBe('DIAGRAM_ARTIFACT_INVALID_JSON');
    expect(view.getByRole('status').textContent).toMatch(/^The diagram artifact is not valid JSON: /);
    expect(view.container.querySelector('.jini-diagram-list')).toBeNull();
  });

  it('lets a host supply its own Diagram registry', () => {
    const customRegistry = new InteractiveUiRegistry({ entries: [{
      id: 'Diagram', provider: 'host', capabilities: ['diagram'], propsSchema: z.object({}),
      Component: ((props: DiagramSpec) => <div data-testid="custom-diagram">{props.nodes.length} nodes</div>) as unknown as ComponentType<Record<string, unknown>>,
    }] });
    const view = render(<ArtifactView file={file(JSON.stringify(spec))} registry={registry}
      slots={{ renderers: { diagram: createDiagramArtifactRenderer({ registry: customRegistry }) } }} />);
    expect(view.getByTestId('custom-diagram').textContent).toBe('2 nodes');
  });

  it('reports a registry with no Diagram entry instead of crashing', () => {
    const view = render(<ArtifactView file={file(JSON.stringify(spec))} registry={registry}
      slots={{ renderers: { diagram: createDiagramArtifactRenderer({ registry: new InteractiveUiRegistry({ entries: [] }) }) } }} />);
    expect(view.getByRole('status').getAttribute('data-error-code')).toBe('DIAGRAM_COMPONENT_UNREGISTERED');
    expect(view.getByRole('status').textContent).toBe('No "Diagram" component is registered.');
  });
});

it('includes the first schema issue path when present and falls back to an invalid diagnostic', () => {
  expect(diagramArtifactSchemaMessage({ path: ['nodes', 0], message: 'Required' }))
    .toBe('The diagram artifact does not match a DiagramSpec at "nodes.0": Required');
  expect(diagramArtifactSchemaMessage({ path: [], message: 'Required' }))
    .toBe('The diagram artifact does not match a DiagramSpec: Required');
  expect(diagramArtifactSchemaMessage(undefined)).toBe('The diagram artifact does not match a DiagramSpec: invalid');
});
