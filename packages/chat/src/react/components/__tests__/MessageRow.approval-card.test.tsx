import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import type { ApprovalCardRequest } from '../../../core/ag-ui/approval-cards.js';
import { MessageRow } from '../MessageRow.js';

const message = { id: 'reply', role: 'assistant', content: 'Please review the handoff.' } as const;
const batch = { kind: 'batch', id: 'handoffs', items: [
  { id: 'east', target: 'East gate handoff' }, { id: 'west', target: 'West gate handoff' },
] } as const satisfies ApprovalCardRequest;
const choice = { kind: 'choice', id: 'slot', target: 'Delivery window', allowCustom: true,
  requestedSchema: { type: 'object', required: ['slot'], properties: {
    slot: { type: 'string', title: 'Time', enum: ['Morning', 'Afternoon', 'Evening'] },
  } } } as const satisfies ApprovalCardRequest;

it('shows two named pending actions in one card and sends mixed decisions together', async () => {
  const user = userEvent.setup();
  const onAnswer = vi.fn(async () => true);
  render(<MessageRow message={message} approvalCards={[{ card: batch, onAnswer }]} />);
  const card = screen.getByRole('group', { name: 'Review actions' });
  const submit = within(card).getByRole('button', { name: 'Submit decisions' });
  expect(submit).toBeDisabled();
  await user.click(within(card).getByRole('button', { name: 'Approve: East gate handoff' }));
  expect(submit).toBeDisabled();
  await user.click(within(card).getByRole('button', { name: 'Deny: West gate handoff' }));
  expect(onAnswer).not.toHaveBeenCalled();
  await user.click(submit);
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ cardId: 'handoffs', answer: { kind: 'batch', decisions: [
    { id: 'east', decision: 'allow' }, { id: 'west', decision: 'deny' },
  ] } });
  expect(await screen.findByText('✓ Approved: East gate handoff · Denied: West gate handoff')).toBeInTheDocument();
  expect(within(card).queryByRole('button')).not.toBeInTheDocument();
});

it('Approve all sends both approvals and collapses to one line', async () => {
  const onAnswer = vi.fn(async () => true);
  render(<MessageRow message={message} approvalCards={[{ card: batch, onAnswer }]} />);
  await userEvent.click(screen.getByRole('button', { name: 'Approve all' }));
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ cardId: 'handoffs', answer: { kind: 'batch', decisions: [
    { id: 'east', decision: 'allow' }, { id: 'west', decision: 'allow' },
  ] } });
  expect(await screen.findByText('✓ Approved: East gate handoff, West gate handoff')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Approve all' })).not.toBeInTheDocument();
});

it('marks the first choice without selecting it and sends the custom answer through the card', async () => {
  const user = userEvent.setup();
  const onAnswer = vi.fn(async () => true);
  render(<MessageRow message={message} approvalCards={[{ card: choice, onAnswer }]} />);
  const first = screen.getAllByRole('radio')[0]!;
  expect(first).toHaveAccessibleName('Morning');
  expect(first).toHaveAccessibleDescription('Recommended');
  expect(first).not.toBeChecked();
  expect(screen.getAllByRole('radio')).toHaveLength(3);
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  await user.click(screen.getByRole('checkbox', { name: 'Your own answer' }));
  await user.type(screen.getByRole('textbox', { name: 'Type your own answer' }), 'Thursday afternoon');
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ cardId: 'slot', answer: { kind: 'choice', value: 'Thursday afternoon' } });
  expect(await screen.findByText('✓ Answered: Delivery window')).toBeInTheDocument();
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
});

const permission = { kind: 'choice', id: 'send', target: 'Send the summary',
  requestedSchema: { type: 'object', required: ['decision'], properties: {
    decision: { type: 'string', oneOf: [{ const: 'allow', title: 'Allow' }, { const: 'deny', title: 'Do not allow' }] },
  } } } as const satisfies ApprovalCardRequest;

it.each([
  { option: 'Allow', receipt: '✓ Approved: Send the summary' },
  { option: 'Do not allow', receipt: 'Denied: Send the summary' },
])('collapses a single allow/deny card to what was decided: $option', async ({ option, receipt }) => {
  const user = userEvent.setup();
  render(<MessageRow message={message} approvalCards={[{ card: permission, onAnswer: vi.fn(async () => true) }]} />);
  await user.click(screen.getByRole('radio', { name: option }));
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  expect(await screen.findByText(receipt)).toBeInTheDocument();
});
