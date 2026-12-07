// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { defaultAppearance, type AppearanceState } from '../index.js';
import { Appearance } from '../react/index.js';

afterEach(cleanup);

it('selects a design system, changes and resets the accent, and opens the contract', async () => {
  const state: AppearanceState = { ...defaultAppearance, imported: [], themes: [
    { id: 'glide', name: 'Glide', builtIn: true }, { id: 'classic', name: 'Classic', builtIn: true },
  ] };
  const saved = vi.fn();
  function Host() {
    const [value, setValue] = useState(state);
    return <Appearance state={value} client={{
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
  fireEvent.click(screen.getByRole('button', { name: 'Classic' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Classic' }).getAttribute('aria-pressed')).toBe('true'));
  await waitFor(() => expect((screen.getByLabelText('Accent colour') as HTMLInputElement).disabled).toBe(false));
  fireEvent.change(screen.getByLabelText('Accent colour'), { target: { value: '#223344' } });
  await waitFor(() => expect(saved).toHaveBeenLastCalledWith({ accent: '#223344' }));
  await waitFor(() => expect((screen.getByRole('button', { name: 'Reset to default' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Reset to default' }));
  await waitFor(() => expect(saved).toHaveBeenLastCalledWith({ accent: null }));
  fireEvent.click(screen.getByRole('button', { name: 'What a design system needs' }));
  expect(screen.getByRole('dialog', { name: 'What a design system needs' })).toBeDefined();
  expect(screen.getByText('--font-ui')).toBeDefined();
  expect(screen.getByText('Font for everyday text: menus, buttons, forms.')).toBeDefined();
});
