import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { TabBar } from '../TabBar.js';
import { resolveTabBarKeyTarget } from '../TabBar.hooks.js';

const a = { id: 'a /<', label: 'Alpha', handle: 'alpha' };
const b = { id: 'b', label: 'Beta' };
const disabled = { id: 'disabled', label: 'Disabled', disabled: true };
const tabs = [a, disabled, b];

it('keeps authored associations, handles and grouping when the host owns panels', () => {
  render(<TabBar tabs={[{ ...a, group: 'Group', tabId: 'authored-tab', ariaControls: 'authored-panel' }]}
    activeId={a.id} onChange={vi.fn()} ariaLabel="Options" />);
  const list = screen.getByRole('tablist');
  const tab = within(within(list).getByRole('group', { name: 'Group' })).getByRole('tab');
  expect(list).toHaveAttribute('aria-orientation', 'horizontal');
  expect(tab).toHaveAttribute('id', 'authored-tab');
  expect(tab).toHaveAttribute('aria-controls', 'authored-panel');
  expect(tab).toHaveAttribute('data-agent-element', 'alpha');
  expect(screen.queryByRole('tabpanel')).toBeNull();
});
