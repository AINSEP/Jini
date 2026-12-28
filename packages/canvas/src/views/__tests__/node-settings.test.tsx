import { buildA2uiCatalogFromRegistry } from '@jini-ai/ui/a2ui';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/v3';
import { createCanvasCatalog, type CanvasDocument, type CanvasNode } from '../core/index.js';
import { CanvasNodeSettings } from '../index.js';

const propsSchema = z.object({
  title: z.string(),
  note: z.string().optional(),
  kind: z.enum(['text', 'select']),
  options: z.array(z.string()).optional(),
  when: z.union([z.string(), z.object({ path: z.string() }).strict()]).optional(),
  extra: z.record(z.unknown()).optional(),
}).strict().superRefine((value, context) => {
  if (value.kind === 'select' && !value.options) {
    context.addIssue({ code: 'custom', path: ['options'], message: 'Options are required when kind is select' });
  }
});
const { catalog } = createCanvasCatalog({
  catalogId: 'forms', buildCatalog: buildA2uiCatalogFromRegistry,
  manifests: [{ id: 'host.form', provider: 'host', capabilities: ['form'], propsSchema }],
});
const node: CanvasNode = { id: 'root', component: 'host.form', props: { title: 'A', kind: 'text', options: ['x'] } };
const document: CanvasDocument = { version: 1, catalogId: 'forms', title: 'Forms', dataModel: { task: { name: 'Demo' } }, nodes: [node] };

function mount(current: CanvasNode = node) {
  const apply = vi.fn<(edit: unknown) => boolean>(() => true);
  const close = vi.fn();
  const element = (next: CanvasNode) =>
    <CanvasNodeSettings catalog={catalog} document={document} node={next} apply={apply} close={close} />;
  const view = render(element(current));
  const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Apply settings' }));
  return { apply, close, submit, update: (next: CanvasNode) => view.rerender(element(next)) };
}

describe('CanvasNodeSettings', () => {
  it('applies only what the person changed over the latest props', () => {
    const view = mount();
    fireEvent.change(screen.getByLabelText('title'), { target: { value: 'B' } });
    fireEvent.change(screen.getByLabelText('options row 1'), { target: { value: 'mine' } });
    view.update({ ...node, label: 'Theirs', props: { title: 'A', kind: 'text', note: 'theirs', options: ['x', 'theirs'] } });
    view.submit();
    expect(view.apply).toHaveBeenCalledWith({
      kind: 'configure', id: 'root', label: 'Theirs', props: { title: 'B', kind: 'text', note: 'theirs', options: ['mine'] },
    });
    expect(view.close).toHaveBeenCalled();
  });

  it('stores a picked data path only where the schema accepts one', async () => {
    const view = mount();
    expect(screen.queryByRole('button', { name: 'Use data for title' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Use data for when' }));
    fireEvent.click(await screen.findByRole('button', { name: /task\.name.*Demo/ }));
    view.submit();
    expect(view.apply).toHaveBeenCalledWith(expect.objectContaining({
      props: { ...node.props, when: { path: '/task/name' } },
    }));
  });

  it('saves changed binding details through the host only on Apply', () => {
    const read = vi.fn(() => ({ selector: 'name' }));
    const write = vi.fn();
    const bound = { ...node, props: { ...node.props, when: { path: '/task/name' } } };
    const apply = vi.fn(() => true);
    render(<CanvasNodeSettings catalog={catalog} document={document} node={bound} apply={apply} close={() => {}}
      bindingDetails={{ read, write }} />);
    fireEvent.change(screen.getByLabelText('Selector'), { target: { value: 'title' } });
    expect(screen.getByLabelText('Selector')).toHaveValue('title');
    expect(write).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Apply settings' }));
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ props: bound.props }));
    expect(write).toHaveBeenCalledWith(expect.objectContaining({
      path: ['when'], binding: { path: '/task/name' }, details: { selector: 'title' },
    }));
  });

  it("shows the catalog's own rules beside the field", () => {
    mount({ ...node, props: { title: 'A', kind: 'text' } });
    fireEvent.change(screen.getByLabelText('kind'), { target: { value: '1' } });
    expect(screen.getByRole('group', { name: 'options' })).toHaveAccessibleDescription('Options are required when kind is select');
  });

  it('does not apply while a JSON box does not parse', () => {
    const view = mount();
    const box = screen.getByLabelText('extra');
    fireEvent.change(box, { target: { value: '{' } });
    fireEvent.blur(box);
    view.submit();
    expect(view.apply).not.toHaveBeenCalled();
    expect(screen.getByText('Fix the JSON that does not parse before applying.')).toBeInTheDocument();
  });
});
