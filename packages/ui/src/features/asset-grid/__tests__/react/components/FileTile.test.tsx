import { render, screen } from '@testing-library/react';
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
