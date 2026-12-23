import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { mediaMessagesEn } from '../../messages.en.js';
import { FolderBar } from '../components/FolderBar.js';

it('opens a folder and sends the same guarded move from the form and a drop', async () => {
  const onNavigate = vi.fn();
  const onMove = vi.fn(async () => true);
  const item = { id: 'image', title: 'Image', version: 2, status: 'active' } as const;
  render(<FolderBar folderId={null} items={[item]} onNavigate={onNavigate} onMove={onMove}
    listFolders={async () => ({ items: [{ id: 'pics', name: 'Photos' }], breadcrumb: [], nextCursor: null })} />);
  fireEvent.click(screen.getByText('Folders'));
  const folder = await screen.findByRole('button', { name: 'Photos' });
  fireEvent.click(folder);
  expect(onNavigate).toHaveBeenCalledWith({ folderId: 'pics' });
  fireEvent.change(screen.getByLabelText('Item to move'), { target: { value: 'image' } });
  fireEvent.change(screen.getByLabelText('Move to folder'), { target: { value: 'id:pics' } });
  fireEvent.click(screen.getByRole('button', { name: 'Move' }));
  fireEvent.drop(folder, { dataTransfer: { getData: () => 'image' } });
  expect(onMove.mock.calls).toEqual([[{ item, folderId: 'pics' }], [{ item, folderId: 'pics' }]]);
});

it('shows the host\'s translated text', async () => {
  const messages = { ...mediaMessagesEn, folders: 'Carpetas', library: 'Biblioteca', itemToMove: 'Elemento', move: 'Mover' };
  render(<FolderBar folderId={null} items={[{ id: 'image', title: 'Image', version: 2, status: 'active' }]} onNavigate={vi.fn()}
    onMove={async () => true} messages={messages} listFolders={async () => ({ items: [], breadcrumb: [], nextCursor: null })} />);
  expect(screen.getByText('Carpetas')).toBeTruthy();
  expect(await screen.findByRole('button', { name: 'Biblioteca' })).toBeTruthy();
  expect(screen.getByLabelText('Elemento')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Mover' })).toBeTruthy();
});
