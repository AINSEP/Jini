import { A2uiSurfaceRenderer, buildA2uiCatalogFromRegistry } from '@jini-ai/ui/a2ui';
import { InteractiveUiRegistry } from '@jini-ai/ui/interactive-ui';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/v3';
import { CanvasEditor, ViewCanvas, type CanvasEditorPorts, type CanvasPageRevision, type CanvasSaveResult, type CanvasViewPorts } from '../index.js';
import { createCanvasCatalog, type CanvasDocument, type CanvasJsonObject } from '../core/index.js';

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

it('rebases an open draft on a published revision before Save and ignores delayed updates', async () => {
  let latest: CanvasPageRevision | undefined;
  let notify!: () => void;
  const remote = { ...document, dataModel: { task: 'Published elsewhere' } };
  const save = vi.fn<CanvasEditorPorts['store']['save']>().mockImplementation(async ({ document: saved }) =>
    ({ status: 'saved', page: { revision: 'r3', document: saved } }));
  const ports: CanvasEditorPorts = {
    ...view, palette: [], newNodeId: () => 'new',
    store: { load: async () => ({ revision: 'r1', document }), save },
    incomingRevision: {
      getSnapshot: () => latest,
      subscribe: ({ listener }) => { notify = listener; return () => {}; },
      isNewer: ({ incoming, current }) => incoming > current,
    },
  };
  render(<CanvasEditor pageId="tasks" ports={ports} />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Page title' }), { target: { value: 'My draft' } });
  act(() => { latest = { revision: 'r2', document: remote }; notify(); });
  expect(screen.getByRole('button', { name: 'Published elsewhere' })).toBeInTheDocument();
  act(() => { latest = { revision: 'r1', document }; notify(); });
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Save page' }));
  await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith({
    pageId: 'tasks', expectedRevision: 'r2', document: { ...remote, title: 'My draft' },
  }));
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
  const onDraftChange = vi.fn();
  const ports: CanvasEditorPorts = {
    ...view, newNodeId: () => 'new', onDraftChange,
    palette: [{ component: 'Text', label: 'Text', create: ({ id }) => ({ node: { id, component: 'Text', props: { text: 'Untitled' } } }) }],
    store: { load: async () => ({ revision: 'r1', document: page }), save },
  };
  render(<CanvasEditor pageId="tasks" ports={ports} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Add component' }));
  expect(screen.getByLabelText('Selected component')).toHaveValue('new');
  fireEvent.change(screen.getByLabelText('Parent component'), { target: { value: 'section' } });
  fireEvent.click(screen.getByRole('button', { name: 'Component settings' }));
  fireEvent.change(screen.getByLabelText('text'), { target: { value: 'Updated' } });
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
  expect(onDraftChange).toHaveBeenLastCalledWith({ pageId: 'tasks', document: save.mock.lastCall![0].document });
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

function deferredSave() {
  let resolve!: (value: CanvasSaveResult) => void;
  const promise = new Promise<CanvasSaveResult>(accept => { resolve = accept; });
  return { promise, resolve };
}

it.each(['store', 'catalog', 'page'])('ignores a pending save from a superseded %s', async (change) => {
  const oldSave = deferredSave();
  const currentSave = deferredSave();
  const save = vi.fn<CanvasEditorPorts['store']['save']>()
    .mockImplementationOnce(() => oldSave.promise)
    .mockImplementationOnce(() => currentSave.promise);
  const current = { ...document, title: 'Current generation' };
  const oldStore = { load: vi.fn<CanvasEditorPorts['store']['load']>()
    .mockResolvedValueOnce({ revision: 'old', document })
    .mockResolvedValue({ revision: 'current', document: current }), save };
  const ports: CanvasEditorPorts = { ...view, palette: [], newNodeId: () => 'new', store: oldStore };
  const next = {
    ...ports,
    catalog: change === 'catalog' ? { ...catalog } : catalog,
    store: change === 'store' ? { load: async () => ({ revision: 'current', document: current }), save } : oldStore,
  };
  const { rerender } = render(<CanvasEditor pageId="tasks" ports={ports} />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Page title' }), { target: { value: 'Old draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save page' }));
  rerender(<CanvasEditor pageId={change === 'page' ? 'different' : 'tasks'} ports={next} />);
  const title = await screen.findByDisplayValue('Current generation');
  expect(screen.getByRole('button', { name: 'Save page' })).toBeEnabled();
  fireEvent.change(title, { target: { value: 'Current draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save page' }));
  await act(async () => oldSave.resolve({ status: 'saved', page: { revision: 'old-saved', document: { ...document, title: 'Old draft' } } }));
  expect(title).toHaveValue('Current draft');
  expect(screen.getByRole('button', { name: 'Save page' })).toBeDisabled();
  expect(save).toHaveBeenNthCalledWith(2, expect.objectContaining({ expectedRevision: 'current' }));
  await act(async () => currentSave.resolve({ status: 'saved', page: { revision: 'current-saved', document: { ...current, title: 'Current draft' } } }));
});

it('refreshes live bindings and actions when only resolved data changes', () => {
  const dispatchAction = vi.fn();
  const ports = { ...view, dispatchAction };
  const { rerender } = render(<ViewCanvas pageId="tasks" document={document} ports={ports} resolvedData={{ task: 'First' }} />);
  expect(screen.getByRole('button', { name: 'First' })).toBeInTheDocument();
  rerender(<ViewCanvas pageId="tasks" document={document} ports={ports} resolvedData={{ task: 'Second' }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Second' }));
  expect(dispatchAction).toHaveBeenCalledWith(expect.objectContaining({ context: { task: 'Second' } }));
  rerender(<ViewCanvas pageId="tasks" document={document} ports={ports} mode="preview" resolvedData={{ task: 'Second' }} />);
  expect(screen.getByRole('button', { name: 'Demo task' })).toBeInTheDocument();
});

it('reads updated resolver snapshots on render even with stable ports', () => {
  let resolved = { task: 'First' };
  const ports = { ...view, resolveData: () => resolved };
  const { rerender } = render(<ViewCanvas pageId="tasks" document={document} ports={ports} />);
  expect(screen.getByRole('button', { name: 'First' })).toBeInTheDocument();
  resolved = { task: 'Second' };
  rerender(<ViewCanvas pageId="tasks" document={document} ports={ports} />);
  expect(screen.getByRole('button', { name: 'Second' })).toBeInTheDocument();
});

it.each([
  [{ ...document, nodes: [...document.nodes.slice(0, 2), { ...document.nodes[2]!, props: { text: false } }] },
    undefined, 'invalid-props', 'label', /invalid properties/i],
  [{ ...document, nodes: document.nodes.slice(0, 2) }, undefined, 'missing-child', 'label', /missing child/i],
  [document, { task: () => false } as unknown as CanvasJsonObject, 'invalid-data-model', undefined, /resolved data/i],
  [document, null as unknown as CanvasJsonObject, 'invalid-data-model', undefined, /resolved data/i],
] as const)('keeps the typed render failure and shows a specific notice', (value, resolvedData, code, nodeId, message) => {
  const fallback = vi.fn(({ code }: { code: string }) => <p>{code}</p>);
  const { rerender } = render(<ViewCanvas pageId="tasks" document={value} ports={view} resolvedData={resolvedData} />);
  expect(screen.getByRole('alert')).toHaveTextContent(message);
  rerender(<ViewCanvas pageId="tasks" document={value} ports={view} resolvedData={resolvedData} renderFailure={fallback} />);
  expect(fallback).toHaveBeenCalledWith(nodeId ? { code, nodeId } : { code });
});
