// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { defaultAppearance } from '../appearance.js';
import { Appearance, type AppearanceClient, type AppearanceProps } from '../react/index.js';

afterEach(cleanup);

const css = ':root { --font-ui: system-ui; --bg: #fff; --surface: #fff; --fg: #000; --muted: #555; --border: #777; --primary: #111; --primary-ink: #fff; --highlight: #123456; --highlight-ink: #fff; }\n:root[data-color-scheme="dark"] { --bg: #000; }';

const state = { ...defaultAppearance, imported: [], themes: [{ id: 'glide', name: 'Glide', builtIn: true }] };
const client = () => ({
  set: vi.fn(async () => {}), importTheme: vi.fn<AppearanceClient['importTheme']>(async () => {}),
  remove: vi.fn(async () => {}), exportActive: vi.fn(async () => ({ manifest: { name: 'G', schemes: ['light', 'dark'] as ('light' | 'dark')[], fonts: [] }, css, fonts: {} })),
});
const show = (props: Partial<AppearanceProps> = {}, host = client()) => {
  render(<Appearance state={state} client={host} resolvedScheme="light" tab="themes" {...props} />);
  return host;
};

// jsdom's File cannot read itself, as a browser's can.
const picked = (text: string, name: string) => Object.assign(new File([text], name), {
  arrayBuffer: async () => new TextEncoder().encode(text).buffer,
});

it('offers loose files only when asked, and imports them without their folders', async () => {
  show();
  expect(screen.queryByLabelText('Upload files')).toBeNull();
  cleanup();

  const host = show({ looseFiles: true });
  fireEvent.change(screen.getByLabelText('Upload files'), { target: { files: [
    picked(JSON.stringify({ name: 'Loose' }), 'manifest.json'), picked(css, 'theme.css'),
  ] } });
  await waitFor(() => expect(host.importTheme).toHaveBeenCalledWith({ package: expect.objectContaining({ css }) }));
});

it('explains the host\'s own token contract', () => {
  show({ tokenContract: [{ name: '--brand-glow', group: 'Accent', required: true, description: 'Glow.' }] });
  expect(document.querySelector('.jini-appearance-contract')!.textContent).toContain('--brand-glow');
  expect(document.querySelector('.jini-appearance-contract')!.textContent).not.toContain('--font-ui');
});

it('follows the resolved scheme until the operator selects an override mode', () => {
  const host = client();
  const props = { state: { ...state, tokenOverrides: {} }, client: host, tab: 'ui' as const };
  const view = render(<Appearance {...props} resolvedScheme="light" />);
  const mode = screen.getByLabelText<HTMLSelectElement>('Override mode');
  expect(mode.value).toBe('light');

  view.rerender(<Appearance {...props} resolvedScheme="dark" />);
  expect(mode.value).toBe('dark');

  fireEvent.change(mode, { target: { value: 'light' } });
  view.rerender(<Appearance {...props} resolvedScheme="light" />);
  view.rerender(<Appearance {...props} resolvedScheme="dark" />);
  expect(mode.value).toBe('light');
});

it('shows the current CSS value for the selected mode before saving an override', async () => {
  const host = {
    ...client(),
    getTokenEditor: (mode: 'light' | 'dark') => ({
      tokens: [{ name: '--bg', value: mode === 'dark' ? '#000' : '#fff' }],
    }),
  };
  const props = { state: { ...state, tokenOverrides: {} }, client: host, tab: 'ui' as const };
  const view = render(<Appearance {...props} resolvedScheme="light" />);
  fireEvent.change(screen.getByLabelText('Token name'), { target: { value: '--bg' } });
  const value = screen.getByLabelText<HTMLInputElement>('CSS value');
  expect(value.value).toBe('#fff');

  fireEvent.change(value, { target: { value: '#456' } });
  view.rerender(<Appearance {...props} resolvedScheme="dark" />);
  expect(value.value).toBe('#000');
  const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save token' });
  expect(save.disabled).toBe(false);
  fireEvent.change(value, { target: { value: '#123' } });
  fireEvent.click(save);
  await waitFor(() => expect(host.set).toHaveBeenCalledWith({ themeId: state.theme, mode: 'dark', tokens: { '--bg': '#123' } }));
});
