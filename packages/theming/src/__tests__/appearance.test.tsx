// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { defaultAppearance, type AppearanceState } from '../index.js';
import { Appearance } from '../react/index.js';

afterEach(cleanup);

it('selects a theme, changes and resets the accent, and opens the contract', async () => {
  const state: AppearanceState = { ...defaultAppearance, imported: [], themes: [
    { id: 'glide', name: 'Glide', builtIn: true }, { id: 'classic', name: 'Classic', builtIn: true },
  ] };
  const saved = vi.fn();
  function Host() {
    const [value, setValue] = useState(state);
    return <Appearance state={value} resolvedScheme="light" client={{
      set: async patch => { saved(patch); setValue(current => ({ ...current, ...patch })); },
      importTheme: async () => {},
      remove: async () => {},
      exportActive: async () => ({ manifest: { name: 'Classic', schemes: ['light', 'dark'], fonts: [] }, css: '', fonts: {} }),
    }} />;
  }
  render(<Host />);
  const dialog = document.querySelector('dialog')!;
  // jsdom lacks showModal; opening changes the same native open attribute.
  dialog.showModal = () => { dialog.open = true; };
  fireEvent.click(screen.getByRole('tab', { name: 'Themes' }));
  fireEvent.click(screen.getByRole('button', { name: 'Classic' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Classic' }).getAttribute('aria-pressed')).toBe('true'));
  fireEvent.click(screen.getByRole('tab', { name: 'UI' }));
  await waitFor(() => expect((screen.getByLabelText('Accent colour') as HTMLInputElement).disabled).toBe(false));
  fireEvent.change(screen.getByLabelText('Accent colour'), { target: { value: '#223344' } });
  await waitFor(() => expect(saved).toHaveBeenLastCalledWith({ accent: '#223344' }));
  await waitFor(() => expect((screen.getByRole('button', { name: 'Reset to default' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Reset to default' }));
  await waitFor(() => expect(saved).toHaveBeenLastCalledWith({ accent: null }));
  fireEvent.click(screen.getByRole('tab', { name: 'Theme files' }));
  fireEvent.click(screen.getByRole('button', { name: 'What a theme needs' }));
  expect(screen.getByRole('dialog', { name: 'What a theme needs' })).toBeDefined();
  expect(screen.getByText('--font-ui')).toBeDefined();
  expect(screen.getByText('Font for everyday text: menus, buttons, forms.')).toBeDefined();
});

const swatch = { bg: '#ffffff', surface: '#ffffff', text: '#000000', border: '#111111' };
const systemState: AppearanceState = { ...defaultAppearance, imported: [], themes: [{ id: 'glide', name: 'Glide', builtIn: true,
  preview: { light: { ...swatch, accent: '#112233' }, dark: { ...swatch, accent: '#334455' } } }] };
const client = {
  set: async () => {},
  importTheme: async () => {},
  remove: async () => {},
  exportActive: async () => ({ manifest: { name: 'Glide', schemes: ['light', 'dark'] as ('light' | 'dark')[], fonts: [] }, css: '', fonts: {} }),
};

it('shows the current dark palette’s accent in system mode', () => {
  const view = render(<Appearance state={systemState} client={client} resolvedScheme="dark" />);
  const accent = screen.getByLabelText<HTMLInputElement>('Accent colour');
  expect(accent.value).toBe('#334455');
  view.rerender(<Appearance state={systemState} client={client} resolvedScheme="light" />);
  expect(accent.value).toBe('#112233');
});

it('shows actionable copy for a typed refusal without exposing its raw message', async () => {
  const set = async () => { throw { code: 'theme-not-found', message: 'private server details' }; };
  render(<Appearance state={systemState} client={{ ...client, set }} resolvedScheme="dark" />);
  fireEvent.click(screen.getByRole('tab', { name: 'Themes' }));
  fireEvent.click(screen.getByRole('button', { name: 'Glide' }));
  expect((await screen.findByRole('alert')).textContent).toBe('That theme is no longer available. Choose another one.');
});

const tabNames = () => screen.getAllByRole('tab').map(tab => tab.textContent);
const selectedTab = () => screen.getByRole('tab', { selected: true }).textContent;

it('places a host tab among its own and moves with the arrow keys', () => {
  render(<Appearance state={systemState} client={client} resolvedScheme="light" copy={{ themesTab: 'Looks' }}
    extraTabs={[{ id: 'logo', label: 'Logo', content: <p>Logo settings</p>, before: 'themes' }]} />);
  expect(tabNames()).toEqual(['UI', 'Logo', 'Looks', 'Theme files']);
  fireEvent.keyDown(screen.getByRole('tab', { name: 'UI' }), { key: 'ArrowRight' });
  expect(selectedTab()).toBe('Logo');
  expect(screen.getByRole('tabpanel').textContent).toBe('Logo settings');
  fireEvent.keyDown(screen.getByRole('tab', { name: 'Logo' }), { key: 'End' });
  expect(selectedTab()).toBe('Theme files');
});

it('shows the tab the host chooses and reports a click without moving on its own', () => {
  const change = vi.fn();
  const view = render(<Appearance state={systemState} client={client} resolvedScheme="light" tab="themes" onTabChange={change} />);
  expect(selectedTab()).toBe('Themes');
  expect(screen.getByRole('button', { name: 'Glide' })).toBeDefined();
  fireEvent.click(screen.getByRole('tab', { name: 'Theme files' }));
  expect(change).toHaveBeenLastCalledWith('files');
  expect(selectedTab()).toBe('Themes');
  view.rerender(<Appearance state={systemState} client={client} resolvedScheme="light" tab="gone" />);
  expect(selectedTab()).toBe('UI');
});

it('names the id when two tabs share one', () => {
  expect(() => render(<Appearance state={systemState} client={client} resolvedScheme="light"
    extraTabs={[{ id: 'themes', label: 'Again', content: null }]} />)).toThrow('"themes" is used twice');
});

it('allows a host to extend Theme files and saves edited CSS as a new theme', async () => {
  const importTheme = vi.fn().mockResolvedValue(undefined);
  const source = await client.exportActive();
  render(<Appearance tab="files" themeFileTools extraThemeFiles={<button>Host action</button>}
    state={systemState} resolvedScheme="light" client={{ ...client, importTheme }} />);
  expect(screen.getByRole('button', { name: 'Host action' })).toBeDefined();
  expect(screen.getByRole('button', { name: 'Download theme.css' })).toBeDefined();
  expect(screen.getByRole('button', { name: 'Download theme template' })).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'Edit theme.css' }));
  const field = await screen.findByLabelText('theme.css');
  const css = ':root { --font-ui: system-ui; }';
  fireEvent.change(field, { target: { value: css } });
  fireEvent.click(screen.getByRole('button', { name: 'Save theme copy' }));
  await waitFor(() => expect(importTheme).toHaveBeenCalledWith({ package: {
    ...source, css, manifest: { ...source.manifest, name: 'Glide copy' },
  } }));
});

it('lets keyboard users focus a panel containing only text', () => {
  render(<Appearance state={systemState} client={client} resolvedScheme="light" tab="info"
    extraTabs={[{ id: 'info', label: 'Information', content: <p>Appearance settings</p> }]} />);
  const panel = screen.getByRole('tabpanel', { name: 'Information' });
  expect(panel.tabIndex).toBe(0);
  panel.focus();
  expect(document.activeElement).toBe(panel);
});
