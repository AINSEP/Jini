import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { Composer } from '../Composer.js';
import { useComposer } from '../../hooks/useComposer.js';
import type { ComposerSlots } from '../../slots.js';

function Harness({ slots }: { slots: ComposerSlots }) {
  const composer = useComposer();
  return <Composer composer={composer} onSend={() => {}} slots={slots} />;
}

it('opens a plus-menu submenu by keyboard, keeps it open on a switch and closes it on an action', async () => {
  const onOpen = vi.fn();
  const onToggle = vi.fn();
  const onAdd = vi.fn();
  const user = userEvent.setup();
  render(<Harness slots={{ plusMenuItems: [{ id: 'tools', label: 'Tools', onSelect: onOpen, submenu: [
    { id: 'add', label: 'Add tool', onSelect: onAdd },
    { id: 'docs', label: 'Docs', checked: true, onSelect: onToggle },
  ] }] }} />);

  await user.click(screen.getByRole('button', { name: 'Add context' }));
  screen.getByRole('menuitem', { name: 'Tools' }).focus();
  await user.keyboard('{ArrowRight}');
  expect(onOpen).toHaveBeenCalledOnce();
  expect(screen.getByRole('menuitem', { name: 'Add tool' })).toHaveFocus();
  await user.keyboard('{ArrowDown}');
  const row = screen.getByRole('menuitemcheckbox', { name: 'Docs' });
  expect(row).toHaveFocus();
  expect(row).toHaveAttribute('aria-checked', 'true');
  await user.keyboard('{Enter}');
  expect(onToggle).toHaveBeenCalledOnce();
  await user.keyboard('{ArrowLeft}');
  expect(screen.getByRole('menuitem', { name: 'Tools' })).toHaveFocus();
  expect(screen.queryByRole('menuitemcheckbox')).toBeNull();

  await user.keyboard('{Enter}');
  await user.click(screen.getByRole('menuitem', { name: 'Add tool' }));
  expect(onAdd).toHaveBeenCalledOnce();
  expect(screen.queryByRole('menu')).toBeNull();
});

it('leaves focus on a dialog that an action row focuses synchronously', async () => {
  const dialog = document.createElement('input');
  const user = userEvent.setup();
  render(<Harness slots={{ plusMenuItems: [{ id: 'tools', label: 'Tools', onSelect: () => {}, submenu: [
    { id: 'add', label: 'Add tool', onSelect: () => { document.body.append(dialog); dialog.focus(); } },
  ] }] }} />);
  await user.click(screen.getByRole('button', { name: 'Add context' }));
  await user.click(screen.getByRole('menuitem', { name: 'Tools' }));
  await user.click(screen.getByRole('menuitem', { name: 'Add tool' }));
  expect(dialog).toHaveFocus();
  dialog.remove();
});
