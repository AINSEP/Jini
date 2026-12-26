import { A2uiSurfaceRenderer, buildA2uiCatalogFromRegistry } from '@jini-ai/ui/a2ui';
import { InteractiveUiRegistry } from '@jini-ai/ui/interactive-ui';
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import {
  createCanvasCatalog, createCustomViews, createCustomViewToolRegistrations, materializeCustomView,
  type CanvasDocument, type CustomViewSnapshot, type CustomViewStore,
} from '../core/index.js';
import { ViewCanvas } from '../ViewCanvas.js';

it('rebases a custom view and renders its separately approved binding under its host root', async () => {
  const registry = new InteractiveUiRegistry({ entries: [] });
  const { catalog } = createCanvasCatalog({ catalogId: 'views', manifests: [], buildCatalog: buildA2uiCatalogFromRegistry });
  const rootId = 'host-panel';
  const base: CanvasDocument = {
    version: 1, rootId, catalogId: 'views', title: 'Panel',
    nodes: [
      { id: rootId, component: 'Column', props: {}, children: ['headline'] },
      { id: 'headline', component: 'Text', props: { text: 'Fallback' } },
    ],
  };
  const latestBase = {
    revision: 'base-2', document: { ...base, nodes: [base.nodes[0]!, { ...base.nodes[1]!, label: 'Updated label' }] },
  };
  const approvals = [{ nodeId: 'headline', property: '/text', path: '/headline', approvalId: 'approval-1' }];
  let saved: CustomViewSnapshot = {
    revision: 'view-1', rootId, base: { revision: 'base-1', document: base },
    document: { ...base, title: 'My panel' }, bindings: approvals,
  };
  const save = vi.fn<CustomViewStore['save']>(async input => {
    if (input.expectedRevision !== saved.revision || input.expectedLatestBaseRevision !== latestBase.revision) return null;
    saved = { ...saved, revision: 'view-2', base: latestBase, document: input.document };
    return { revision: saved.revision };
  });
  const views = createCustomViews({
    catalog, store: { load: async ({ scope }) => scope === 'owner' ? { view: saved, latestBase } : null, save },
  });
  const tools = createCustomViewToolRegistrations({ views, policy: { authorize: () => 'allow' } });
  const invoke = (id: string, input: unknown) => tools.find(tool => tool.descriptor.id === id)!.handler({
    input, principal: { id: 'owner' }, run: { id: 'run' }, executionId: 'call', signal: new AbortController().signal,
  });
  const expectedDocument = { ...latestBase.document, title: 'My panel' };
  expect(await invoke('view.rebase', { id: 'panel', expectedRevision: 'view-1' })).toEqual({
    ok: true, revision: 'view-2', document: expectedDocument,
  });
  expect(save).toHaveBeenCalledExactlyOnceWith({
    scope: 'owner', id: 'panel', expectedRevision: 'view-1', expectedLatestBaseRevision: 'base-2',
    document: expectedDocument, baseRevision: 'base-2',
  });
  expect(saved.bindings).toBe(approvals);
  expect(await invoke('view.rebase', { id: 'panel', expectedRevision: 'view-1' })).toBeNull();

  const rendered = materializeCustomView({ catalog, rootId, value: saved.document, bindings: saved.bindings });
  if (!rendered.ok) throw new Error(rendered.issue.code);
  render(<ViewCanvas pageId="panel" document={rendered.document} resolvedData={{ headline: 'Approved value' }} ports={{
    catalog, clock: { nowMs: () => 0 }, ids: { next: () => 'action' },
    render: props => <A2uiSurfaceRenderer registry={registry} {...props} />,
    decorate: ({ node, content }) => <div data-testid={node.id}>{content}</div>,
  }} />);
  expect(screen.getByTestId(rootId)).toHaveTextContent('Approved value');

  await expect(invoke('view.update', { id: 'panel', expectedRevision: 'view-2', document: {
    ...saved.document, nodes: [saved.document.nodes[0], { ...saved.document.nodes[1], props: { text: 'New fallback' } }],
  } })).resolves.toEqual({ ok: false, issue: { code: 'conflict', nodeId: 'headline' } });
  expect(save).toHaveBeenCalledTimes(1);
});
