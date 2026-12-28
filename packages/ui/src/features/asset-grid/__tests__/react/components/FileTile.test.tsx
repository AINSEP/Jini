import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { I18nProvider } from '../../../../i18n/context.js';
import { FileTile, FileTileIcon, FolderTile } from '../../../index.js';

it('opens named folders and files by keyboard and respects disabled tiles', async () => {
  const open = vi.fn();
  const user = userEvent.setup();
  render(<>
    <FolderTile name="Reports" onOpen={open} />
    <FileTile name="report.PDF" onOpen={open} disabled />
  </>);
  await user.tab();
  expect(screen.getByRole('button', { name: 'Open folder Reports' })).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(open).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: 'Open file report.PDF' })).toBeDisabled();
});

it('shares file type icons and uses a generic file icon for unknown extensions', () => {
  const { container } = render(<>
    <FileTileIcon kind="file" name="report.PDF" />
    <FileTileIcon kind="file" name="table.XLSX" />
    <FileTileIcon kind="file" name="file.unknown" />
  </>);
  expect([...container.querySelectorAll('[aria-hidden="true"][data-file-type]')].map(icon => icon.getAttribute('data-file-type')))
    .toEqual(['pdf', 'spreadsheet', 'file']);
});

it('looks up the accessible name in the active dictionary', () => {
  render(<I18nProvider initialLocale="es" dictionaries={{ es: { 'Open folder {name}': 'Abrir carpeta {name}' } }}>
    <FolderTile name="Datos" onOpen={vi.fn()} />
  </I18nProvider>);
  expect(screen.getByRole('button', { name: 'Abrir carpeta Datos' })).toBeInTheDocument();
});

it('keeps the default markup when no optional prop is passed', () => {
  render(<><FolderTile name="Reports" onOpen={vi.fn()} /><FileTile name="a.pdf" onOpen={vi.fn()} /></>);
  for (const [button, name] of [
    [screen.getByRole('button', { name: 'Open folder Reports' }), 'Reports'],
    [screen.getByRole('button', { name: 'Open file a.pdf' }), 'a.pdf'],
  ] as const) {
    expect(button.getAttributeNames().sort()).toEqual(['aria-label', 'class', 'title', 'type']);
    expect(button).toHaveAttribute('title', name);
    expect([...button.children].map(child => child.className)).toEqual(['jini-file-tile-icon', 'jini-file-tile__name']);
  }
});

it.each([['file', FileTile], ['folder', FolderTile]] as const)('gives the %s tile a host title and data attributes', (_kind, Component) => {
  const widened = { 'data-item': '7', className: 'host' };
  render(<Component name="Reports" onOpen={vi.fn()} title="Updated today" dataAttributes={widened} />);
  const button = screen.getByRole('button', { name: /Reports/ });
  expect(button).toHaveAttribute('title', 'Updated today');
  expect(button).toHaveAttribute('data-item', '7');
  expect(button).toHaveClass('jini-file-tile');
  expect(button).not.toHaveClass('host');
});

it('shows a decorative preview, falls back to the icon when it fails, and tries a new source', () => {
  const { container, rerender } = render(<FileTile name="photo.png" onOpen={vi.fn()} previewSrc="/one.png" />);
  const preview = () => container.querySelector('img');
  expect(preview()).toHaveAttribute('src', '/one.png');
  expect(preview()).toHaveAttribute('alt', '');
  expect(container.querySelector('.jini-file-tile-icon')).toBeNull();
  expect(screen.getByRole('button', { name: 'Open file photo.png' })).toBeInTheDocument();
  fireEvent.error(preview()!);
  expect(preview()).toBeNull();
  expect(container.querySelector('.jini-file-tile-icon')).toHaveAttribute('data-file-type', 'image');
  rerender(<FileTile name="photo.png" onOpen={vi.fn()} previewSrc="/two.png" />);
  expect(preview()).toHaveAttribute('src', '/two.png');
});

it.each([null, '', undefined])('shows the icon for the preview source %j', previewSrc => {
  const { container } = render(<FileTile name="photo.png" onOpen={vi.fn()} previewSrc={previewSrc} />);
  expect(container.querySelector('img')).toBeNull();
  expect(container.querySelector('.jini-file-tile-icon')).not.toBeNull();
});
