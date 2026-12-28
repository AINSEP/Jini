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
  extra: z.unknown().optional(),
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

describe('CanvasNodeSettings keeps every edit a JSON editor would allow', () => {
  const open = z.object({
    title: z.string(), flag: z.boolean().optional(), tags: z.array(z.string()).optional(),
    style: z.object({ tone: z.string().optional() }).passthrough().optional(),
  }).passthrough();
  const either = z.union([z.object({ a: z.string() }).strict(), z.object({ b: z.number() }).strict()]);
  const built = createCanvasCatalog({
    catalogId: 'open', buildCatalog: buildA2uiCatalogFromRegistry,
    manifests: [{ id: 'host.open', provider: 'host', capabilities: ['form'], propsSchema: open },
      { id: 'host.either', provider: 'host', capabilities: ['form'], propsSchema: either }],
  });

  function show(component: string, props: CanvasNode['props']) {
    const apply = vi.fn<(edit: unknown) => boolean>(() => true);
    const target: CanvasNode = { id: 'root', component, props };
    render(<CanvasNodeSettings catalog={built.catalog} node={target} apply={apply} close={vi.fn()}
      document={{ ...document, catalogId: 'open', nodes: [target] }} />);
    return {
      type: (label: string, text: string) => {
        fireEvent.change(screen.getByLabelText(label), { target: { value: text } });
        fireEvent.blur(screen.getByLabelText(label));
      },
      applied: () => {
        fireEvent.click(screen.getByRole('button', { name: 'Apply settings' }));
        return (apply.mock.calls.at(-1)?.[0] as { props: unknown } | undefined)?.props;
      },
    };
  }

  it('adds, changes and removes properties the schema does not name, at any depth', () => {
    const view = show('host.open', { title: 'A', legacy: 1, style: { tone: 'warm', glow: true } });
    view.type('Other properties', '{"added":[2]}');
    view.type('Other properties of style', '{"glow":false}');
    expect(view.applied()).toEqual({ title: 'A', added: [2], style: { tone: 'warm', glow: false } });
  });

  it('refuses a value that is not an object in the other-properties box', () => {
    const view = show('host.open', { title: 'A' });
    view.type('Other properties', '[1]');
    expect(screen.getByText('Enter a JSON object.')).toBeInTheDocument();
    expect(view.applied()).toBeUndefined();
  });

  it('unsets an optional switch and list', () => {
    const view = show('host.open', { title: 'A', flag: false, tags: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Clear flag' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear tags' }));
    expect(view.applied()).toEqual({ title: 'A' });
  });

  it('edits props whose schema cannot be split into fields', () => {
    const view = show('host.either', { a: 'x' });
    view.type('Other properties', '{"b":2}');
    expect(view.applied()).toEqual({ b: 2 });
  });
});
