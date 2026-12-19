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

it.each([
  ['horizontal', 'ArrowRight', 'ArrowLeft', 'ArrowDown'],
  ['vertical', 'ArrowDown', 'ArrowUp', 'ArrowRight'],
] as const)('navigates the %s axis, wraps, skips disabled tabs and preserves other keys', (orientation, next, previous, orthogonal) => {
  const onChange = vi.fn();
  const { rerender } = render(<TabBar tabs={tabs} activeId={a.id} onChange={onChange} ariaLabel="Options" orientation={orientation} />);
  const alpha = screen.getByRole('tab', { name: 'Alpha' });
  const beta = screen.getByRole('tab', { name: 'Beta' });
  expect(fireEvent.keyDown(alpha, { key: orthogonal })).toBe(true);
  for (const modifier of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) {
    expect(fireEvent.keyDown(alpha, { key: next, [modifier]: true })).toBe(true);
  }
  expect(onChange).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(alpha, { key: next })).toBe(false);
  expect(onChange).toHaveBeenLastCalledWith(b.id);
  expect(beta).toHaveFocus();
  expect(resolveTabBarKeyTarget({ tabs, activeId: a.id, key: previous }, { orientation })).toBe(2);
  expect(resolveTabBarKeyTarget({ tabs, activeId: 'removed', key: 'Home' }, { orientation })).toBe(0);
  expect(resolveTabBarKeyTarget({ tabs, activeId: 'removed', key: 'End' }, { orientation })).toBe(2);
  rerender(<TabBar tabs={tabs} activeId={b.id} onChange={onChange} ariaLabel="Options" orientation={orientation} />);
  fireEvent.keyDown(beta, { key: next });
  expect(onChange).toHaveBeenLastCalledWith(a.id);
  expect(alpha).toHaveFocus();
});

it('keeps nested control keys with their origin', () => {
  const onChange = vi.fn();
  render(<TabBar tabs={[{ ...a, icon: <input data-testid="nested-control" /> }, b]}
    activeId={a.id} onChange={onChange} ariaLabel="Options" />);
  expect(fireEvent.keyDown(screen.getByTestId('nested-control'), { key: 'ArrowRight' })).toBe(true);
  expect(onChange).not.toHaveBeenCalled();
});

function Counter() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>{count}</button>;
}

it('uses linked, distinct panel IDs and preserves mounted state and order across selection and reorder', () => {
  const onChange = vi.fn();
  const layout = vi.fn(({ list, panels }) => <><aside>{list}</aside><main>{panels}</main></>);
  const renderPanel = () => <Counter />;
  const bar = (entries: typeof tabs, activeId: string) =>
    <TabBar tabs={entries} activeId={activeId} onChange={onChange} ariaLabel="Options" renderPanel={renderPanel} layout={layout} />;
  const { rerender } = render(<>{bar(tabs, a.id)}<TabBar tabs={[a]} activeId={a.id}
    onChange={onChange} ariaLabel="Other" renderPanel={renderPanel} /></>);
  expect(layout).toHaveBeenCalledTimes(1);
  const list = screen.getByRole('tablist', { name: 'Options' });
  const main = screen.getByRole('main');
  const [alpha, unavailable, beta] = within(main).getAllByRole('tabpanel', { hidden: true });
  const tab = within(list).getByRole('tab', { name: 'Alpha' });
  expect(tab).toHaveAttribute('aria-controls', alpha!.id);
  expect(tab).toHaveAttribute('data-agent-element', 'alpha');
  expect(alpha).toHaveAttribute('aria-labelledby', tab.id);
  expect(alpha!.id).toMatch(/^[\w:-]+$/);
  expect(alpha!.id).not.toBe(screen.getAllByRole('tabpanel')[1]!.id);
  expect(alpha).toHaveAttribute('tabindex', '0');
  expect(unavailable).toHaveAttribute('hidden');
  expect(beta).toHaveAttribute('hidden');
  fireEvent.click(within(alpha!).getByRole('button', { name: '0' }));
  rerender(<>{bar([b, a, disabled], b.id)}<TabBar tabs={[a]} activeId={a.id}
    onChange={onChange} ariaLabel="Other" renderPanel={renderPanel} /></>);
  expect(within(main).getAllByRole('tabpanel', { hidden: true })).toEqual([beta, alpha, unavailable]);
  expect(alpha).toHaveAttribute('hidden');
  expect(alpha).not.toHaveAttribute('tabindex');
  expect(beta).toHaveAttribute('tabindex', '0');
  rerender(<>{bar([b, a, disabled], a.id)}</>);
  expect(within(alpha!).getByRole('button', { name: '1' })).toBeVisible();
});

it('falls back for a disabled or removed selection and leaves all-disabled panels hidden', () => {
  const onChange = vi.fn();
  const bar = (entries: typeof tabs, activeId: string) =>
    <TabBar tabs={entries} activeId={activeId} onChange={onChange} ariaLabel="Options" renderPanel={id => id} />;
  const { rerender } = render(bar(tabs, disabled.id));
  expect(screen.getByRole('tabpanel', { name: 'Alpha' })).toBeVisible();
  expect(screen.getByRole('tab', { name: 'Alpha' })).toHaveAttribute('aria-selected', 'true');
  rerender(bar([disabled, b], a.id));
  expect(screen.getByRole('tabpanel', { name: 'Beta' })).toBeVisible();
  rerender(bar([disabled], b.id));
  expect(screen.queryByRole('tabpanel')).toBeNull();
  expect(screen.getByRole('tab')).toHaveAttribute('tabindex', '-1');
  expect(onChange).not.toHaveBeenCalled();
});

it.each(['horizontal', 'vertical'] as const)('uses authored DOM IDs for mounted panels in %s tabs', orientation => {
  render(<TabBar tabs={[
    { ...a, tabId: 'author-tab', ariaControls: 'author-panel' },
    { ...b, ariaControls: 'beta-panel' },
  ]} activeId={a.id} onChange={vi.fn()} ariaLabel="Options" orientation={orientation}
    renderPanel={id => id} />);
  const alpha = screen.getByRole('tab', { name: 'Alpha' });
  const panel = screen.getByRole('tabpanel', { name: 'Alpha' });
  expect(alpha).toHaveAttribute('id', 'author-tab');
  expect(alpha).toHaveAttribute('aria-controls', 'author-panel');
  expect(panel).toHaveAttribute('id', 'author-panel');
  expect(panel).toHaveAttribute('aria-labelledby', 'author-tab');
  const beta = screen.getByRole('tab', { name: 'Beta' });
  expect(beta).toHaveAttribute('aria-controls', 'beta-panel');
  expect(document.getElementById('beta-panel')).toHaveAttribute('aria-labelledby', beta.id);
  expect(beta.id).not.toBe('');
});

it('rejects duplicate tab IDs',  () => {
  expect(() => render(<TabBar tabs={[a, a]} activeId={a.id} onChange={vi.fn()} ariaLabel="Options" />))
    .toThrow(expect.objectContaining({ message: 'TabBar requires unique tab IDs', code: 'DUPLICATE_TAB_ID' }));
});
