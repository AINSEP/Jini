// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import * as kit from '@jini-ai/ui-kit/react';
import { openTestSqlite } from './test-sqlite.js';
import { createSqliteMemoryStore } from './sqlite.js';
import { MemoryRecordsPage } from './react.js';

afterEach(cleanup);

it('shows both kinds of records and edits, trashes and restores a procedure', async () => {
  const db = openTestSqlite(':memory:');
  try {
    const store = createSqliteMemoryStore({ db });
    const actor = { createdBy: 'operator' };
    store.save({ type: 'note', title: 'Coffee', body: 'Use medium roast' }, actor);
    const record = store.save({ type: 'procedure', title: 'Bread', whenToUse: 'When baking', steps: 'Combine ingredients' }, actor);
    render(<MemoryRecordsPage kit={kit} api={{
      list: store.list, read: store.read, listFields: store.listFields,
      save: input => store.save(input, actor), delete: store.delete, restore: store.restore,
    }}/>);
    expect(await screen.findByRole('button', { name: 'Coffee' })).toBeInstanceOf(HTMLButtonElement);

    fireEvent.click(await screen.findByRole('button', { name: 'Bread' }));
    fireEvent.change(await screen.findByLabelText('Steps'), { target: { value: 'Proof the dough' } });
    fireEvent.click(screen.getByRole('button', { name: 'Bread' }));
    expect(screen.getByLabelText<HTMLTextAreaElement>('Steps').value).toBe('Proof the dough');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByLabelText('Steps')).toBeNull());
    fireEvent.click(await screen.findByRole('button', { name: 'Bread' }));
    expect((await screen.findByLabelText<HTMLTextAreaElement>('Steps')).value).toBe('Proof the dough');
    fireEvent.click(screen.getByRole('button', { name: 'Move to trash' }));
    await waitFor(() => expect(screen.queryByLabelText('Steps')).toBeNull());

    fireEvent.change(screen.getByLabelText('View'), { target: { value: 'trash' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Bread' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }));
    expect(await screen.findByText('No records here.')).toBeInstanceOf(HTMLElement);
    expect(store.read(record)).toMatchObject({ steps: 'Proof the dough', deletedAt: null, lastUsedAt: null });
  } finally {
    cleanup();
    db.close();
  }
});

it('keeps draft edits when a save fails and saves them on retry', async () => {
  const db = openTestSqlite(':memory:');
  try {
    const store = createSqliteMemoryStore({ db });
    const actor = { createdBy: 'operator' };
    const record = store.save({ type: 'note', title: 'Coffee', body: 'Old preference' }, actor);
    let fail = true;
    render(<MemoryRecordsPage kit={kit} api={{
      list: store.list, read: store.read, delete: store.delete, restore: store.restore,
      save: input => {
        if (fail) throw new Error('Could not save memory.');
        return store.save(input, actor);
      },
    }}/>);
    fireEvent.click(await screen.findByRole('button', { name: 'Coffee' }));
    fireEvent.change(await screen.findByLabelText('Body'), { target: { value: 'New preference' } });
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'preference' } });
    fireEvent.change(screen.getByLabelText('Tags (one per line)'), { target: { value: 'drinks\ncoffee' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Could not save memory.')).toBeInstanceOf(HTMLElement);
    expect(screen.getByLabelText<HTMLTextAreaElement>('Body').value).toBe('New preference');
    expect(store.read(record)).toMatchObject({ body: 'Old preference', kind: 'note', tags: [] });
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByLabelText('Body')).toBeNull());
    expect(store.read(record)).toMatchObject({ body: 'New preference', kind: 'preference', tags: ['drinks', 'coffee'] });
  } finally {
    cleanup();
    db.close();
  }
});

it('edits a number with a number input and filters on the persisted typed value', async () => {
  const db = openTestSqlite(':memory:');
  try {
    const store = createSqliteMemoryStore({ db });
    const owner = { createdBy: 'owner' };
    const lower = store.save({ type: 'note', title: 'Smaller', fields: [{ name: 'Cost', type: 'number', value: 9 }] }, owner);
    store.save({ type: 'note', title: 'Larger', fields: [{ name: 'Cost', type: 'number', value: 10.5 }] }, owner);
    render(<MemoryRecordsPage kit={kit} api={{
      list: store.list, listFields: store.listFields, read: store.read,
      save: input => store.save(input, owner), delete: store.delete, restore: store.restore,
    }}/>);
    fireEvent.click(await screen.findByRole('button', { name: 'Smaller' }));
    const input = await screen.findByLabelText<HTMLInputElement>('Field value');
    expect(input.type).toBe('number');
    fireEvent.change(input, { target: { value: '8.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByLabelText('Field value')).toBeNull());
    expect(store.read(lower).fields).toEqual([{ name: 'Cost', type: 'number', value: 8.5 }]);
    await within(screen.getByLabelText('Filter field')).findByRole('option', { name: 'Cost' });
    fireEvent.change(screen.getByLabelText('Filter field'), { target: { value: 'Cost' } });
    fireEvent.change(screen.getByLabelText('Filter operation'), { target: { value: 'gt' } });
    fireEvent.change(screen.getByLabelText('Filter value'), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByRole('button', { name: 'Larger' })).toBeInstanceOf(HTMLButtonElement);
    expect(screen.queryByRole('button', { name: 'Smaller' })).toBeNull();
  } finally {
    cleanup();
    db.close();
  }
});

it('backs up a page when moving its final record to trash', async () => {
  const db = openTestSqlite(':memory:');
  try {
    const store = createSqliteMemoryStore({ db });
    for (let index = 0; index < 26; index++) {
      const row = store.save({ type: 'note', title: `Record ${index}` }, { createdBy: 'owner' });
      db.prepare('UPDATE mem_records SET updated_at = ? WHERE id = ?').run(index, row.id);
    }
    render(<MemoryRecordsPage kit={kit} api={{
      list: store.list, read: store.read, save: input => store.save(input, { createdBy: 'owner' }),
      delete: store.delete, restore: store.restore,
    }}/>);
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Record 0' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Move to trash' }));
    expect(await screen.findByRole('button', { name: 'Record 25' })).toBeInstanceOf(HTMLButtonElement);
    expect(store.list({ deleted: true })[0]?.title).toBe('Record 0');
  } finally {
    cleanup();
    db.close();
  }
});
