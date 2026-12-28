import { buildA2uiCatalogFromRegistry } from '@jini-ai/ui/a2ui';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/v4';
import { createCanvasCatalog, type CanvasDocument, type CanvasNode } from '../core/index.js';
import { CanvasNodeSettings } from '../index.js';

const propsSchema = z.object({
  title: z.string(),
  kind: z.enum(['text', 'select']),
  count: z.number().int().optional(),
  tone: z.string().default('calm'),
  options: z.array(z.string()).nullable().optional(),
  when: z.union([z.string(), z.object({ path: z.string() }).strict()]).optional(),
}).strict().superRefine((value, context) => {
  if (value.kind === 'select' && !value.options) {
    context.addIssue({ code: 'custom', path: ['options'], message: 'Options are required when kind is select' });
  }
});
const { catalog, query } = createCanvasCatalog({
  catalogId: 'forms', buildCatalog: buildA2uiCatalogFromRegistry,
  manifests: [{ id: 'host.form', provider: 'host', capabilities: ['form'], propsSchema }],
});
const node: CanvasNode = { id: 'root', component: 'host.form', props: { title: 'A', kind: 'text' } };
const document: CanvasDocument = { version: 1, catalogId: 'forms', title: 'Forms', dataModel: { task: 'Demo' }, nodes: [node] };

describe('CanvasNodeSettings with a Zod 4 schema', () => {
  it('describes the props without the safe-integer limits or requiring defaults', () => {
    const described = query.describe({ id: 'host.form' })!.propsSchema as {
      properties: Record<string, object>; required: string[];
    };
    expect(described.properties['count']).toEqual({ type: 'integer' });
    expect(described.required).toEqual(['title', 'kind']);
  });

  it('draws fields, offers data, shows the schema rules and applies the change', async () => {
    const apply = vi.fn<(edit: unknown) => boolean>(() => true);
    render(<CanvasNodeSettings catalog={catalog} document={document} node={node} apply={apply} close={() => {}} />);
    fireEvent.change(screen.getByLabelText('title'), { target: { value: 'B' } });
    fireEvent.change(screen.getByLabelText('count'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('kind'), { target: { value: '1' } });
    expect(screen.getByRole('group', { name: 'options' })).toHaveAccessibleDescription('Options are required when kind is select');
    fireEvent.click(screen.getByRole('button', { name: 'Add row to options' }));
    fireEvent.change(screen.getByLabelText('options row 1'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use data for when' }));
    fireEvent.click(await screen.findByRole('button', { name: /task.*Demo/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply settings' }));
    expect(apply).toHaveBeenCalledWith({
      kind: 'configure', id: 'root', props: { title: 'B', kind: 'select', count: 3, options: ['x'], when: { path: '/task' } },
    });
  });
});
