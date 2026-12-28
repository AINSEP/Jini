import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { ResourceMonitorDialog } from '../index.js';
import type { ResourceProcessRow, ResourceReading, ResourceTableProps } from '../ResourceTable.js';

const props: ResourceTableProps<ResourceReading, ResourceProcessRow> = {
  groups: [{ id: 'worker', title: 'Worker', stop: { label: 'Stop worker', disabled: false },
    processes: [{ pid: 42, name: 'worker', role: 'worker', cpuPercent: 2.5, rssBytes: 20 }] }],
  onStop: () => {},
  labels: { caption: 'Process readings', process: 'Process', pid: 'PID', memory: 'Memory', cpu: 'CPU',
    actions: 'Actions', unavailable: 'Unavailable' },
  format: { cpu: ({ percent }) => `${percent}%`, memory: ({ bytes }) => `${bytes} B`, role: () => '', warning: () => '' },
};

it('shows readings, forwards Stop, and restores focus when dismissed with Escape', async () => {
  const stop = vi.fn();
  function Harness() {
    const [open, setOpen] = useState(false);
    return <><button onClick={() => setOpen(true)}>Open monitor</button>
      <ResourceMonitorDialog {...props} open={open} onClose={() => setOpen(false)} onStop={stop} /></>;
  }
  render(<Harness />);
  const user = userEvent.setup();
  const trigger = screen.getByRole('button', { name: 'Open monitor' });
  expect(screen.queryByRole('dialog')).toBeNull();
  await user.click(trigger);
  const dialog = screen.getByRole('dialog', { name: 'Process monitor' });
  expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus();
  expect(within(dialog).getByRole('table', { name: 'Process readings' })).toHaveTextContent('2.5%');
  await user.click(within(dialog).getByRole('button', { name: 'Stop worker' }));
  expect(stop).toHaveBeenCalledWith({ id: 'worker' });
  fireEvent(dialog, new Event('cancel', { cancelable: true }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(trigger).toHaveFocus();
});

it('offers Close and describes an empty snapshot', async () => {
  const close = vi.fn();
  const user = userEvent.setup();
  render(<ResourceMonitorDialog {...props} groups={[]} open onClose={close} />);
  const dialog = screen.getByRole('dialog');
  expect(within(dialog).getByText('No processes to display.')).toBeInTheDocument();
  await user.click(within(dialog).getByRole('button', { name: 'Close' }));
  expect(close).toHaveBeenCalledOnce();
});

it('draws only the header and the table or empty message when no slot is passed', () => {
  const { rerender } = render(<ResourceMonitorDialog {...props} open onClose={() => {}} />);
  const dialog = screen.getByRole('dialog');
  expect([...dialog.children].map(child => child.className)).toEqual(['jini-resource-monitor__header', 'jini-resource-monitor__table']);
  rerender(<ResourceMonitorDialog {...props} groups={[]} open onClose={() => {}} total={false} notes={null} />);
  expect([...dialog.children].map(child => child.tagName)).toEqual(['HEADER', 'P']);
});

it.each([['with groups', props.groups], ['without groups', []]] as const)('shows the host total and notes %s', (_name, groups) => {
  render(<ResourceMonitorDialog {...props} groups={groups} open onClose={() => {}} total={0} notes={<p>CPU is per core.</p>} />);
  const dialog = screen.getByRole('dialog');
  expect(dialog.querySelector('.jini-resource-monitor__total')).toHaveTextContent(/^0$/);
  expect(dialog.querySelector('.jini-resource-monitor__notes')).toContainElement(within(dialog).getByText('CPU is per core.'));
});

it('names the dialog with the host title and carries its data attributes', () => {
  render(<ResourceMonitorDialog {...props} open onClose={() => {}} title="Site usage" dataAttributes={{ 'data-surface': 'usage' }} />);
  const dialog = screen.getByRole('dialog', { name: 'Site usage' });
  expect(within(dialog).getByRole('heading', { name: 'Site usage' })).toBeInTheDocument();
  expect(dialog).toHaveAttribute('data-surface', 'usage');
  expect(dialog).toHaveClass('jini-resource-monitor');
});

it('keeps the built-in title and adds no data attributes by default', () => {
  render(<ResourceMonitorDialog {...props} open onClose={() => {}} />);
  const dialog = screen.getByRole('dialog', { name: 'Process monitor' });
  expect(dialog.getAttributeNames().sort()).toEqual(['aria-labelledby', 'aria-modal', 'class', 'open']);
});

it('keeps its own attributes over ones smuggled in through a widened object', () => {
  const widened = { 'data-surface': 'usage', className: 'host', 'aria-modal': 'false' };
  render(<ResourceMonitorDialog {...props} open onClose={() => {}} dataAttributes={widened} />);
  const dialog = screen.getByRole('dialog');
  expect(dialog).toHaveClass('jini-resource-monitor');
  expect(dialog).not.toHaveClass('host');
  expect(dialog).toHaveAttribute('aria-modal', 'true');
});
