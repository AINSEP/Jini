import { A2uiSurfaceRenderer, buildA2uiCatalogFromRegistry } from '@jini-ai/ui/a2ui';
import { InteractiveUiRegistry } from '@jini-ai/ui/interactive-ui';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/v3';
import { CanvasEditor, ViewCanvas, type CanvasEditorPorts, type CanvasViewPorts } from '../index.js';
import { createCanvasCatalog, type CanvasDocument } from '../core/index.js';

const registry = new InteractiveUiRegistry({ entries: [] });
const { catalog } = createCanvasCatalog({ catalogId: 'page', manifests: [], buildCatalog: buildA2uiCatalogFromRegistry });
const document: CanvasDocument = {
  version: 1, catalogId: 'page', title: 'Tasks',
  dataModel: { task: 'Demo task' },
  nodes: [
    { id: 'root', component: 'Column', props: {}, children: ['open'] },
    { id: 'open', component: 'Button', props: { action: { event: { name: 'operation-key', context: { task: { path: '/task' } } } } }, children: ['label'] },
    { id: 'label', component: 'Text', props: { text: { path: '/task' } } },
  ],
};
const view: CanvasViewPorts = {
  catalog, clock: { nowMs: () => 0 }, ids: { next: () => 'action' },
  render: props => <A2uiSurfaceRenderer registry={registry} {...props} />,
};

describe('ViewCanvas', () => {
  it('resolves live data, decorates nodes and dispatches only approved host action IDs', () => {
    const dispatchAction = vi.fn();
    const resolveData = vi.fn(() => ({ task: 'Current task' }));
    const ports: CanvasViewPorts = { ...view, dispatchAction, resolveData, decorate: ({ node, content }) => <div data-testid={node.id}>{content}</div> };
    const { rerender } = render(<ViewCanvas pageId="tasks" document={document} ports={ports} mode="preview" />);
    expect(screen.getByTestId('label')).toHaveTextContent('Demo task');
    expect(screen.getByRole('button', { name: 'Demo task' }).closest('[inert]')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Demo task' }));
    expect(dispatchAction).not.toHaveBeenCalled();
    expect(resolveData).not.toHaveBeenCalled();

    rerender(<ViewCanvas pageId="tasks" document={document} ports={ports} />);
    fireEvent.click(screen.getByRole('button', { name: 'Current task' }));
    expect(dispatchAction).toHaveBeenCalledWith({
      pageId: 'tasks', nodeId: 'open', actionId: 'operation-key', context: { task: 'Current task' },
    });
  });
});

describe('CanvasEditor', () => {
  it('does not retry a stale save until asked, then saves against the rebased revision', async () => {
    const remote = { ...document, dataModel: { task: 'Updated elsewhere' } };
    const save = vi.fn<CanvasEditorPorts['store']['save']>()
      .mockResolvedValueOnce({ status: 'stale', current: { revision: 'r2', document: remote } })
      .mockImplementation(async ({ document: saved }) => ({ status: 'saved', page: { revision: 'r3', document: saved } }));
    const ports: CanvasEditorPorts = {
      ...view, palette: [], newNodeId: () => 'new',
      store: { load: async () => ({ revision: 'r1', document }), save },
    };
    render(<CanvasEditor pageId="tasks" ports={ports} />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Page title' }), { target: { value: 'My draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save page' }));
    await screen.findByText(/rebased/i);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenNthCalledWith(1, expect.objectContaining({ expectedRevision: 'r1' }));

    fireEvent.click(screen.getByRole('button', { name: 'Save page' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save).toHaveBeenNthCalledWith(2, {
      pageId: 'tasks', expectedRevision: 'r2', document: { ...remote, title: 'My draft' },
    });
  });
});

it('keeps a conflicting draft visible and refuses to save until the conflict is resolved', async () => {
  const save = vi.fn<CanvasEditorPorts['store']['save']>().mockResolvedValue({
    status: 'stale', current: { revision: 'r2', document: { ...document, title: 'Remote title' } },
  });
  const copy = vi.fn();
  const ports: CanvasEditorPorts = {
    ...view, palette: [], newNodeId: () => 'new', copy,
    store: { load: async () => ({ revision: 'r1', document }), save },
  };
  render(<CanvasEditor pageId="tasks" ports={ports} />);
  const title = await screen.findByRole('textbox', { name: 'Page title' });
  fireEvent.change(title, { target: { value: 'Local title' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save page' }));
  await screen.findByText(/conflicts with this draft/);
  expect(title).toHaveValue('Local title');
  expect(screen.getByRole('button', { name: 'Save page' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Copy page' }));
  expect(copy).toHaveBeenCalledWith({ pageId: 'tasks', document: { ...document, title: 'Local title' } });
  fireEvent.click(screen.getByRole('button', { name: 'Discard draft and load latest' }));
  expect(title).toHaveValue('Remote title');
  expect(save).toHaveBeenCalledTimes(1);
});

it('renders an admitted custom container through explicit ordered child slots', () => {
  const schema = z.object({ panes: z.array(z.string()) }).strict();
  const manifest = { id: 'host.grid', provider: 'host', capabilities: ['layout'], propsSchema: schema };
  const { catalog } = createCanvasCatalog({
    catalogId: 'custom', manifests: [manifest], buildCatalog: buildA2uiCatalogFromRegistry,
  }, { childSlots: new Map([['host.grid', { keys: ['panes'], encode: children => ({ panes: children.map(node => node.id) }) }]]) });
  const ports: CanvasViewPorts = {
    ...view, catalog, render: props => <A2uiSurfaceRenderer {...props} registry={registry} renderComponent={adapter => {
      if (adapter.component.component !== manifest.id) return undefined;
      return <section aria-label="Grid">{schema.parse(adapter.component.props).panes.map(adapter.renderChild)}</section>;
    }} />,
  };
  const value: CanvasDocument = { ...document, catalogId: 'custom', nodes: [
    { id: 'root', component: manifest.id, props: {}, children: ['second', 'first'] },
    { id: 'first', component: 'Text', props: { text: 'First in storage' } },
    { id: 'second', component: 'Text', props: { text: 'Second in storage' } },
  ] };
  render(<ViewCanvas pageId="grid" document={value} ports={ports} />);
  expect(screen.getByRole('region', { name: 'Grid' }).textContent).toBe('Second in storageFirst in storage');
});

it('adds from the palette, reparents by stable ID, and saves settings with the loaded revision', async () => {
  const save = vi.fn<CanvasEditorPorts['store']['save']>().mockImplementation(async ({ document: saved }) =>
    ({ status: 'saved', page: { revision: 'r2', document: saved } }));
  const page: CanvasDocument = { ...document, nodes: [
    { id: 'root', component: 'Column', props: {}, children: ['section'] },
    { id: 'section', component: 'Column', props: {}, children: [] },
  ] };
  const ports: CanvasEditorPorts = {
    ...view, newNodeId: () => 'new',
    palette: [{ component: 'Text', label: 'Text', create: ({ id }) => ({ node: { id, component: 'Text', props: { text: 'Untitled' } } }) }],
    store: { load: async () => ({ revision: 'r1', document: page }), save },
  };
  render(<CanvasEditor pageId="tasks" ports={ports} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Add component' }));
  expect(screen.getByLabelText('Selected component')).toHaveValue('new');
  fireEvent.change(screen.getByLabelText('Parent component'), { target: { value: 'section' } });
  fireEvent.click(screen.getByRole('button', { name: 'Component settings' }));
  fireEvent.change(screen.getByLabelText('Properties JSON'), { target: { value: '{"text":"Updated"}' } });
  fireEvent.click(screen.getByRole('button', { name: 'Apply settings' }));
  expect(screen.getByText('Updated')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Save page' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith({
    pageId: 'tasks', expectedRevision: 'r1',
    document: { ...page, nodes: [
      { ...page.nodes[0]!, children: ['section'] },
      { ...page.nodes[1]!, children: ['new'] },
      { id: 'new', component: 'Text', props: { text: 'Updated' } },
    ] },
  }));
});

it('keeps edits available after the save port rejects', async () => {
  const save = vi.fn<CanvasEditorPorts['store']['save']>().mockRejectedValue(new Error('private storage detail'));
  const ports: CanvasEditorPorts = {
    ...view, palette: [], newNodeId: () => 'new',
    store: { load: async () => ({ revision: 'r1', document }), save },
  };
  render(<CanvasEditor pageId="tasks" ports={ports} />);
  const title = await screen.findByRole('textbox', { name: 'Page title' });
  fireEvent.change(title, { target: { value: 'Unsaved title' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save page' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Your draft is still open');
  expect(screen.queryByText(/private storage detail/)).not.toBeInTheDocument();
  expect(title).toHaveValue('Unsaved title');
  expect(save).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: 'Save page' })).toBeEnabled();
});
