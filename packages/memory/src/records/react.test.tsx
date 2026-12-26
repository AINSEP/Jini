// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import * as kit from '@jini-ai/ui-kit/react';
import { openNodeSqliteClient } from '@jini-ai/db/kernel/sqlite';
import { createSqliteMemoryStore } from './sqlite.js';
import { MemoryRecordsPage } from './react.js';

afterEach(cleanup);

it('shows both kinds of records and edits, trashes and restores a procedure', async () => {
  const db = openNodeSqliteClient(':memory:');
  try {
    const store = createSqliteMemoryStore({ db });
    const actor = { createdBy: 'operator' };
    store.save({ type: 'note', title: 'Coffee', body: 'Use medium roast' }, actor);
    const record = store.save({ type: 'procedure', title: 'Bread', whenToUse: 'When baking', steps: 'Combine ingredients' }, actor);
    render(<MemoryRecordsPage kit={kit} api={{
      list: store.list, read: ref => store.read(ref, { includeDeleted: true }),
      save: input => store.save(input, actor), delete: store.delete, restore: store.restore,
    }}/>);
    expect(await screen.findByRole('button', { name: 'Coffee' })).toBeInstanceOf(HTMLButtonElement);

    fireEvent.click(await screen.findByRole('button', { name: 'Bread' }));
    fireEvent.change(await screen.findByLabelText('Steps'), { target: { value: 'Proof the dough' } });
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
  const db = openNodeSqliteClient(':memory:');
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
