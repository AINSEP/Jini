import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { ThemeGalleryPicker, type ThemeGalleryItem } from '../index.js';

const items: readonly ThemeGalleryItem[] = [
  { id: 'paper', name: 'Paper', preview: <span>Paper preview</span>, swatches: ['#fff', '#000'] },
  { id: 'ocean', name: 'Ocean', preview: <span>Ocean preview</span>, swatches: ['#112233'] },
];

it('names each button for its theme and shows decorative previews and swatches', () => {
  render(<ThemeGalleryPicker items={items} selectedId="paper" onSelect={vi.fn()} ariaLabel="Themes" />);
  const group = within(screen.getByRole('group', { name: 'Themes' }));
  const paper = group.getByRole('button', { name: 'Paper', pressed: true });
  expect(within(paper).getByText('Paper preview').parentElement).toHaveAttribute('aria-hidden', 'true');
  const swatches = paper.querySelectorAll<HTMLElement>('.jini-theme-gallery__swatch');
  expect([...swatches].map((swatch) => swatch.style.backgroundColor)).toEqual(['rgb(255, 255, 255)', 'rgb(0, 0, 0)']);
  expect(swatches[0]?.parentElement).toHaveAttribute('aria-hidden', 'true');
  expect(group.getByRole('button', { name: 'Ocean', pressed: false })).toBeInTheDocument();
});

it('emits keyboard activation and reflects selection only after the host updates it', async () => {
  const user = userEvent.setup();
  const onSelect = vi.fn();
  const view = (selectedId: string | null) => <ThemeGalleryPicker items={items} selectedId={selectedId} onSelect={onSelect} ariaLabel="Themes" />;
  const { rerender } = render(view(null));
  const ocean = screen.getByRole('button', { name: 'Ocean', pressed: false });
  await user.tab();
  await user.tab();
  expect(ocean).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(onSelect.mock.calls).toEqual([['ocean']]);
  expect(ocean).toHaveAttribute('aria-pressed', 'false');
  rerender(view('ocean'));
  expect(ocean).toHaveAttribute('aria-pressed', 'true');
});

it('renders a named empty gallery when the catalog is empty', () => {
  render(<ThemeGalleryPicker items={[]} selectedId={null} onSelect={vi.fn()} ariaLabel="Themes" />);
  expect(within(screen.getByRole('group', { name: 'Themes' })).queryByRole('button')).toBeNull();
});
