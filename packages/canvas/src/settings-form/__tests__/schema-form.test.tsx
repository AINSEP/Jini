import { fireEvent, render, screen } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  SchemaForm, hasUnparsedInput, schemaProblems,
  type JsonSchema, type SchemaBindingPort, type SchemaFormProps, type SchemaValue,
} from '../index.js';

type Extra = Partial<Omit<SchemaFormProps, 'schema' | 'value' | 'onChange'>>;

function mount(schema: JsonSchema, initial: SchemaValue, extra: Extra = {}) {
  const changed = vi.fn<SchemaFormProps['onChange']>();
  function Host(): ReactNode {
    const [value, setValue] = useState(initial);
    return <SchemaForm schema={schema} value={value} {...extra}
      onChange={(next, meta) => { setValue(next); changed(next, meta); }} />;
  }
  const view = render(<Host />);
  return { ...view, changed, latest: () => changed.mock.lastCall?.[0] };
}

const object = (properties: Record<string, unknown>, required: string[] = []): JsonSchema =>
  ({ type: 'object', properties, required });

describe('SchemaForm controls', () => {
  it('edits text, number, on/off and choice fields and keeps keys the schema does not name', () => {
    const view = mount(object({
      title: { type: 'string' }, size: { type: 'number' }, open: { type: 'boolean' },
      kind: { type: 'string', enum: ['bar', 'line'] },
    }), { extra: 'kept', title: 'Old' });
    fireEvent.change(screen.getByLabelText('title'), { target: { value: 'New' } });
    fireEvent.change(screen.getByLabelText('size'), { target: { value: '4' } });
    fireEvent.click(screen.getByLabelText('open'));
    fireEvent.change(screen.getByLabelText('kind'), { target: { value: '1' } });
    expect(view.latest()).toEqual({ extra: 'kept', title: 'New', size: 4, open: true, kind: 'line' });
    expect(view.changed).toHaveBeenLastCalledWith(expect.anything(), { path: ['kind'] });
  });

  it('shows each choice by its own name, and the value itself where it has none', () => {
    const view = mount(object({
      action: { oneOf: [{ const: 'view.zoomIn', title: 'Zoom in' }, { const: 'view.zoomOut', title: 'Zoom out' }], default: 'view.zoomOut' },
      mark: { anyOf: [{ const: 'bar', title: 'Bars' }, { const: 'line' }] },
    }), {});
    expect([...screen.getByLabelText('action').querySelectorAll('option')].map(option => option.textContent))
      .toEqual(['Default (Zoom out)', 'Zoom in', 'Zoom out']);
    expect([...screen.getByLabelText('mark').querySelectorAll('option')].map(option => option.textContent))
      .toEqual(['Not set', 'Bars', 'line']);
    fireEvent.change(screen.getByLabelText('action'), { target: { value: '0' } });
    expect(view.latest()).toEqual({ action: 'view.zoomIn' });
  });

  it('edits multiline text without losing line breaks in the saved value', () => {
    const view = mount(object({ notes: { type: 'string' } }), { notes: 'First\nSecond' });
    const notes = screen.getByRole('textbox', { name: 'notes' });
    expect(notes.tagName).toBe('TEXTAREA');
    expect(notes).toHaveValue('First\nSecond');
    fireEvent.change(notes, { target: { value: 'First' } });
    expect(screen.getByRole('textbox', { name: 'notes' })).toBe(notes);

    const edited = 'First\n\nUpdated second line\n';
    fireEvent.change(notes, { target: { value: edited } });
    fireEvent.blur(notes);
    expect(view.changed).toHaveBeenLastCalledWith({ notes: edited }, { path: ['notes'] });
    expect(notes).toHaveValue(edited);
  });

  it('uses a multiline default as a placeholder without saving it', () => {
    const fallback = 'First\nSecond';
    const view = mount(object({ notes: { type: 'string', default: fallback } }), {});
    const notes = screen.getByRole('textbox', { name: 'notes' });
    expect(notes.tagName).toBe('TEXTAREA');
    expect(notes).toHaveAttribute('placeholder', fallback);
    expect(notes).toHaveValue('');
    expect(view.changed).not.toHaveBeenCalled();
  });

  it('shows defaults without writing them and removes a cleared optional value', () => {
    const view = mount(object({
      title: { type: 'string' }, tone: { type: 'string', enum: ['calm', 'loud'], default: 'calm' },
      size: { type: 'number', default: 3 },
    }), { title: 'x' });
    expect(screen.getByLabelText('size')).toHaveAttribute('placeholder', '3');
    expect(screen.getByRole('option', { name: 'Default (calm)' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('title'), { target: { value: '' } });
    expect(view.latest()).toEqual({});
  });

  it('draws the plain branch of a union that also admits object forms', () => {
    mount(object({
      text: { anyOf: [{ type: 'string' }, { type: 'object', properties: { ref: { type: 'string' } } }] },
      again: { $ref: '#/properties/text' },
    }), { text: 'a', again: 'b' });
    expect(screen.getByLabelText('text')).toHaveValue('a');
    expect(screen.getByLabelText('again')).toHaveValue('b');
  });

  it('falls back to a JSON box for one property only and reports text that does not parse', () => {
    const view = mount(object({ title: { type: 'string' }, grid: { type: 'array', items: { type: 'array', items: {} } } }),
      { title: 'x', grid: [[1]] });
    const box = screen.getByLabelText('grid');
    expect(box.tagName).toBe('TEXTAREA');
    expect(screen.getByLabelText('title').tagName).toBe('INPUT');
    fireEvent.change(box, { target: { value: '[[' } });
    fireEvent.blur(box);
    expect(screen.getByRole('alert')).toHaveTextContent('Enter valid JSON.');
    expect(hasUnparsedInput({ element: view.container })).toBe(true);
    expect(view.changed).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: '[[2]]' } });
    fireEvent.blur(box);
    expect(view.latest()).toEqual({ title: 'x', grid: [[2]] });
    expect(hasUnparsedInput({ element: view.container })).toBe(false);
  });

  it('draws a list of lists as nested rows', () => {
    const view = mount(object({ grid: { type: 'array', items: { type: 'array', items: { type: 'number' } } } }), { grid: [[1]] });
    fireEvent.change(screen.getByLabelText('grid row 1 row 1'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add row to grid row 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add row to grid' }));
    expect(view.latest()).toEqual({ grid: [[2, 0], []] });
    expect(view.container.querySelector('textarea')).toBeNull();
  });

  it('adds, renames, retypes and removes entries of a free-form map', () => {
    const view = mount(object({ args: { type: 'object', additionalProperties: {} } }), { args: { city: 'Oslo', flag: true } });
    expect(screen.getByLabelText('args flag').tagName).toBe('TEXTAREA');
    fireEvent.change(screen.getByLabelText('args city'), { target: { value: 'Rome' } });
    expect(screen.getByLabelText('New name for args')).toHaveAttribute('placeholder', 'Entry name');
    fireEvent.change(screen.getByLabelText('New name for args'), { target: { value: 'limit' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add entry to args' }));
    fireEvent.change(screen.getByLabelText('args limit'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Type of args limit'), { target: { value: 'number' } });
    expect(view.latest()).toEqual({ args: { city: 'Rome', flag: true, limit: 5 } });
    expect(view.changed).toHaveBeenLastCalledWith(expect.anything(), { path: ['args'] });
    const name = screen.getByLabelText('Name of args entry city');
    fireEvent.change(name, { target: { value: 'limit' } });
    fireEvent.blur(name);
    expect(screen.getByRole('alert')).toHaveTextContent('Names must be filled in and different.');
    expect(name).toHaveValue('city');
    fireEvent.change(name, { target: { value: 'town' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'Remove flag from args' }));
    expect(view.latest()).toEqual({ args: { town: 'Rome', limit: 5 } });
  });

  it('checks each map value against the value schema', () => {
    const schema = object({ sizes: { type: 'object', additionalProperties: { type: 'number', minimum: 1 } } });
    expect(schemaProblems({ schema, value: { sizes: { a: 0, b: 'x' } } }).map(problem => [problem.path.join('.'), problem.code]))
      .toEqual([['sizes.a', 'minimum'], ['sizes.b', 'type']]);
  });

  it.each([
    { type: ['string', 'number'] },
    { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'object', properties: { path: { type: 'string' } } }] },
  ])('lets a value be text or a number', property => {
    const view = mount(object({ size: property }), { size: '42' });
    expect(screen.getByLabelText('size')).toHaveValue('42');
    fireEvent.change(screen.getByLabelText('Type of size'), { target: { value: 'number' } });
    expect(view.latest()).toEqual({ size: 42 });
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '' } });
    expect(screen.getByRole('spinbutton')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '7' } });
    fireEvent.change(screen.getByLabelText('Type of size'), { target: { value: 'text' } });
    expect(view.latest()).toEqual({ size: '7' });
  });

  it('picks empty for a value that may be null', () => {
    const view = mount(object({ value: { type: ['number', 'null'] } }, ['value']), { value: 2 });
    fireEvent.click(screen.getByLabelText('No value for value'));
    expect(view.latest()).toEqual({ value: null });
    expect(screen.getByRole('spinbutton')).toBeDisabled();
  });

  it('adds, reorders and removes rows of objects within the row limits', () => {
    const row = object({ name: { type: 'string' }, value: { anyOf: [{ type: 'number' }, { type: 'null' }] } }, ['name', 'value']);
    const view = mount(object({ rows: { type: 'array', items: row, minItems: 1, maxItems: 2 } }), { rows: [{ name: 'a', value: 1, tag: 't' }] });
    expect(screen.getByRole('button', { name: 'Remove rows row 1' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Add row to rows' }));
    expect(screen.getByRole('button', { name: 'Add row to rows' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Move rows row 2 up' }));
    expect(view.latest()).toEqual({ rows: [{}, { name: 'a', value: 1, tag: 't' }] });
    fireEvent.click(screen.getByRole('button', { name: 'Remove rows row 1' }));
    expect(view.latest()).toEqual({ rows: [{ name: 'a', value: 1, tag: 't' }] });
    expect(view.changed).toHaveBeenLastCalledWith(expect.anything(), { path: ['rows'] });
  });

  it('uses the schema the host supplies for a free property', () => {
    const view = mount(object({ config: {} }), { config: { city: 'Oslo' } }, {
      schemaFor: ({ path }) => path.join('.') === 'config' ? object({ city: { type: 'string' } }) : undefined,
    });
    fireEvent.change(screen.getByLabelText('city'), { target: { value: 'Rome' } });
    expect(view.latest()).toEqual({ config: { city: 'Rome' } });
  });
});

describe('problems', () => {
  const schema = object({
    name: { type: 'string', pattern: '^[a-z]+$', maxLength: 3 }, size: { type: 'number', minimum: 2 },
    need: { type: 'string' },
  }, ['need']);

  it('links each field to its own label, hint and error when path spellings overlap', () => {
    mount(object({
      'a-b': { type: 'string', description: 'Flat hint' },
      a: object({ b: { type: 'string', description: 'Nested hint' } }),
    }), { 'a-b': 'flat', a: { b: 'nested' } }, {
      validate: () => [{ path: ['a-b'], message: 'Flat error' }, { path: ['a', 'b'], message: 'Nested error' }],
    });
    const flat = screen.getByLabelText('a-b');
    const nested = screen.getByLabelText('b');
    expect(flat.id).not.toBe(nested.id);
    expect(flat).toHaveValue('flat');
    expect(nested).toHaveValue('nested');
    expect(flat).toHaveAccessibleDescription('Flat hint Flat error');
    expect(nested).toHaveAccessibleDescription('Nested hint Nested error');
  });

  it('reports required, range, length and pattern problems', () => {
    expect(schemaProblems({ schema, value: { name: 'ABCD', size: 1 } }).map(problem => [problem.path[0], problem.code]))
      .toEqual([['name', 'max_length'], ['name', 'pattern'], ['size', 'minimum'], ['need', 'required']]);
  });

  it('shows schema and host problems beside their fields, translated', () => {
    mount(schema, { size: 1 }, {
      translate: text => `[${text}]`,
      validate: () => [{ path: ['name'], message: 'Name is needed for this size' }, { path: ['size'], message: 'ignored duplicate' }],
    });
    expect(screen.getByLabelText('size')).toHaveAccessibleDescription('[Must be at least 2.]');
    expect(screen.getByLabelText('name')).toHaveAccessibleDescription('[Name is needed for this size]');
    expect(screen.getByLabelText('need')).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('data picker', () => {
  function port(list: SchemaBindingPort['list']) {
    const bound = new Map<string, string>();
    const write = vi.fn<SchemaBindingPort['write']>(({ path, option }) => {
      if (option) bound.set(path.join('.'), option.label); else bound.delete(path.join('.'));
    });
    const bindings: SchemaBindingPort = {
      list, write, read: ({ path }) => bound.has(path.join('.')) ? { path: bound.get(path.join('.'))! } : null,
    };
    return { bindings, write };
  }
  const schema = object({ title: { type: 'string' } }, ['title']);

  it('loads choices, writes the picked one through the port and hides the literal problem', async () => {
    const option = { label: 'Customer name', path: '/customer/name', sample: 'Ada' };
    const { bindings, write } = port(async () => [option]);
    render(<SchemaForm schema={schema} value={{}} onChange={() => {}} bindings={bindings} />);
    fireEvent.click(screen.getByRole('button', { name: 'Use data for title' }));
    expect(screen.getByRole('status')).toHaveTextContent('Loading data choices');
    fireEvent.click(await screen.findByRole('button', { name: /Customer name.*Ada/ }));
    expect(write).toHaveBeenCalledWith({ path: ['title'], option });
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stop using data for title' }));
    expect(write).toHaveBeenLastCalledWith({ path: ['title'], option: null });
  });

  it("edits a bound field's refresh, selector and arguments through the port", () => {
    const update = vi.fn<NonNullable<SchemaBindingPort['update']>>();
    let binding: ReturnType<SchemaBindingPort['read']> = { path: '/orders', refresh: 30, selector: 'items' };
    const bindings: SchemaBindingPort = {
      list: () => [], write: () => {}, read: () => binding,
      update: input => { update(input); binding = { path: '/orders', ...input.details }; },
      detailsSchema: () => object({
        refresh: { type: 'number', title: 'Refresh' }, selector: { type: 'string', title: 'Selector' },
        arguments: object({ region: { type: 'string' } }),
      }),
    };
    render(<SchemaForm schema={schema} value={{}} onChange={() => {}} bindings={bindings} />);
    fireEvent.change(screen.getByLabelText('Refresh'), { target: { value: '60' } });
    fireEvent.change(screen.getByLabelText('Selector'), { target: { value: 'rows' } });
    fireEvent.change(screen.getByLabelText('region'), { target: { value: 'north' } });
    expect(update).toHaveBeenLastCalledWith({ path: ['title'], details: { refresh: 60, selector: 'rows', arguments: { region: 'north' } } });
    expect(screen.queryByRole('button', { name: 'Use data for region' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Selector'), { target: { value: '' } });
    expect(update).toHaveBeenLastCalledWith({ path: ['title'], details: { refresh: 60, arguments: { region: 'north' } } });
  });

  it('leaves binding details alone for a port that cannot save them', () => {
    const bindings: SchemaBindingPort = { list: () => [], write: () => {}, read: () => ({ path: '/orders', selector: 'items' }) };
    render(<SchemaForm schema={schema} value={{}} onChange={() => {}} bindings={bindings} />);
    expect(screen.queryByRole('group', { name: 'Data settings for title' })).not.toBeInTheDocument();
  });

  it('says when there is nothing to pick', async () => {
    render(<SchemaForm schema={schema} value={{}} onChange={() => {}} bindings={port(() => []).bindings} />);
    fireEvent.click(screen.getByRole('button', { name: 'Use data for title' }));
    expect(await screen.findByText('No data is available for this property.')).toBeInTheDocument();
  });

  it.each([
    [Object.assign(new Error('Source is offline.'), { code: 'SOURCE_OFFLINE' }), 'Source is offline. (SOURCE_OFFLINE)'],
    [new Error('secret detail'), 'Data choices could not be loaded.'],
  ])('shows a failed list and offers a retry', async (error, text) => {
    const list = vi.fn<SchemaBindingPort['list']>().mockRejectedValueOnce(error).mockResolvedValue([]);
    render(<SchemaForm schema={object({ title: { type: 'string' } })} value={{}} onChange={() => {}} bindings={port(list).bindings} />);
    fireEvent.click(screen.getByRole('button', { name: 'Use data for title' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(screen.queryByText(/secret detail/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No data is available for this property.')).toBeInTheDocument();
  });
});
