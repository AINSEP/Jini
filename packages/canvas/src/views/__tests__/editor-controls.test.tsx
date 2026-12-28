import { buildA2uiCatalogFromRegistry } from '@jini-ai/ui/a2ui';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { createCanvasCatalog, editCanvas, type CanvasDocument } from '../core/index.js';
import { CanvasNodeControls, CanvasParentControl } from '../index.js';

const { catalog } = createCanvasCatalog({ catalogId: 'page', manifests: [], buildCatalog: buildA2uiCatalogFromRegistry });
const start: CanvasDocument = {
  version: 1, catalogId: 'page', title: 'New view',
  nodes: [
    { id: 'root', component: 'Column', props: {}, children: ['first', 'second', 'box'] },
    { id: 'first', component: 'Text', props: { text: 'one' } },
    { id: 'second', component: 'Text', props: { text: 'two' } },
    { id: 'box', component: 'Row', props: {}, children: [] },
  ],
};

/** A host's own dialog: it holds the draft and applies edits with the headless core. */
function Dialog({ id }: { id: string }): ReactNode {
  const [document, setDocument] = useState(start);
  const [selected, setSelected] = useState(id);
  const node = document.nodes.find(item => item.id === selected)!;
  const apply = (edit: Parameters<typeof editCanvas>[0]['edit']): boolean => {
    const result = editCanvas({ document, edit, catalog });
    if (result.ok) setDocument(result.document);
    return result.ok;
  };
  return <>
    <CanvasNodeControls document={document} node={node} apply={apply} onSelect={setSelected} />
    <CanvasParentControl document={document} node={node} apply={apply} catalog={catalog} />
    <output>{selected}: {document.nodes.map(item => `${item.id}[${item.children?.join() ?? ''}]`).join(' ')}</output>
  </>;
}

describe('exported node controls', () => {
  it('moves, re-parents and removes a node in a host dialog', () => {
    render(<Dialog id="second" />);
    expect(screen.queryByRole('button', { name: 'Component settings' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Move up' }));
    expect(screen.getByRole('status')).toHaveTextContent('root[second,first,box]');
    fireEvent.change(screen.getByRole('combobox', { name: 'Parent component' }), { target: { value: 'box' } });
    expect(screen.getByRole('status')).toHaveTextContent('root[first,box]');
    expect(screen.getByRole('status')).toHaveTextContent('box[second]');
    fireEvent.click(screen.getByRole('button', { name: 'Remove component' }));
    expect(screen.getByRole('status')).toHaveTextContent('box: root[first,box]');
  });

  it('draws no parent control and no enabled edits for the root', () => {
    render(<Dialog id="root" />);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    for (const button of screen.getAllByRole('button')) expect(button).toBeDisabled();
  });
});
