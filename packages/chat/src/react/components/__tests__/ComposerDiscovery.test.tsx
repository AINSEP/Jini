import { createRef, useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ComposerDiscoveryMenu, ComposerSlashMenu } from '../ComposerDiscovery.js';
import type { ComposerDiscoveryMenuProps } from '../ComposerDiscovery.js';

const t = (key: string) => key;
const item = { id: 'mcp', label: 'MCP servers', description: 'Connect a server' };

function menu(overrides: Partial<ComposerDiscoveryMenuProps> = {}) {
  const props: ComposerDiscoveryMenuProps = {
    groups: [{ id: 'tools', label: 'Tools', items: [item] }, { id: 'empty', label: 'Empty group', items: [] }],
    open: true, disabled: false, attachmentInputRef: createRef(), onToggle: vi.fn(), onClose: vi.fn(),
    onSelect: vi.fn(), onAttachmentChange: vi.fn(), t, ...overrides,
  };
  return { props, ...render(<ComposerDiscoveryMenu {...props} />) };
}

afterEach(cleanup);

describe('ComposerDiscoveryMenu', () => {
  it('renders nothing when no group has items', () => {
    const { container } = menu({ groups: [{ id: 'empty', label: 'Empty group', items: [] }] });
    expect(container.innerHTML).toBe('');
  });

  it('omits empty groups and labels items with their description', () => {
    menu();
    expect(screen.getAllByRole('group').map(g => g.getAttribute('aria-label'))).toEqual(['Tools']);
    expect(screen.getByRole('menuitem', { name: /MCP servers/ }).getAttribute('aria-describedby')).toBe('jini-composer-discovery-desc-mcp');
  });

  it('Escape closes an open menu and claims the key; other keys and a closed menu do not', () => {
    const open = menu();
    const button = screen.getByRole('button', { name: 'Add context' });
    expect(fireEvent.keyDown(button, { key: 'Enter' })).toBe(true);
    expect(open.props.onClose).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(button, { key: 'Escape' })).toBe(false);
    expect(open.props.onClose).toHaveBeenCalledTimes(1);
    cleanup();
    const closed = menu({ open: false });
    expect(fireEvent.keyDown(screen.getByRole('button', { name: 'Add context' }), { key: 'Escape' })).toBe(true);
    expect(closed.props.onClose).not.toHaveBeenCalled();
  });

  it('moves keyboard focus into each menu, wraps within it and restores focus on Escape', async () => {
    function ControlledMenu() {
      const [open, setOpen] = useState(false);
      return <ComposerDiscoveryMenu t={t} groups={[{ id: 'tools', label: 'Tools', items: [item] }]}
        open={open} disabled={false} attachmentInputRef={createRef()} onToggle={() => setOpen(!open)}
        onClose={() => setOpen(false)} onSelect={vi.fn()} onAttachmentChange={vi.fn()}
        submenus={[{ id: 'more', label: 'More', onSelect: () => {}, submenu: [
          { id: 'first', label: 'First', onSelect: () => {} }, { id: 'last', label: 'Last', onSelect: () => {} },
        ] }]} />;
    }
    const user = userEvent.setup();
    render(<ControlledMenu />);
    await user.tab();
    const trigger = screen.getByRole('button', { name: 'Add context' });
    expect(trigger).toHaveFocus();
    await user.keyboard('{Enter}');
    const first = screen.getByRole('menuitem', { name: /^MCP servers/ });
    expect(first).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    const more = screen.getByRole('menuitem', { name: 'More' });
    expect(more).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('menuitem', { name: 'First' })).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('menuitem', { name: 'Last' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'First' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(more).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(first).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(trigger).toHaveFocus();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('shows the in-progress label and disables the picker while uploading', () => {
    menu({ attachmentPicker: { onFiles: vi.fn(), uploading: true } });
    const attach = screen.getByRole('menuitem', { name: 'Attaching files…' }) as HTMLButtonElement;
    expect(attach.disabled).toBe(true);
    expect((screen.getByTestId('composer-attachment-input') as HTMLInputElement).disabled).toBe(true);
  });
});

describe('ComposerDiscoveryMenu attach description', () => {
  it('shows it under Attach files and describes the item with it, keeping the name', () => {
    menu({ attachmentPicker: { onFiles: vi.fn(), description: 'Images up to 5 MB' } });
    const attach = screen.getByRole('menuitem', { name: 'Attach files' });
    expect(attach.textContent).toContain('Images up to 5 MB');
    expect(document.getElementById(attach.getAttribute('aria-describedby')!)?.textContent).toBe('Images up to 5 MB');
  });
});

describe('ComposerSlashMenu', () => {
  it('renders nothing without matches', () => {
    const { container } = render(<ComposerSlashMenu matches={[]} activeIndex={0} onSelect={vi.fn()} t={t} />);
    expect(container.innerHTML).toBe('');
  });

  it('keeps focus in the textarea on mousedown and selects on click', () => {
    const onSelect = vi.fn();
    render(<ComposerSlashMenu matches={[{ groupId: 'tools', groupLabel: 'Tools', item }]} activeIndex={0} onSelect={onSelect} t={t} />);
    const option = screen.getByRole('option', { name: /MCP servers/ });
    expect(fireEvent.mouseDown(option)).toBe(false);
    fireEvent.click(option);
    expect(onSelect).toHaveBeenCalledWith(item);
  });
});
