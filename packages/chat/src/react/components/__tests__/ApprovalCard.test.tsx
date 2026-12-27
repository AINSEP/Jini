import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { readApprovalCardRequest, type ApprovalCardRequest } from '../../../core/ag-ui/approval-cards.js';
import { MessageList } from '../MessageList.js';
import { ApprovalCard, type ApprovalCardProps } from '../ApprovalCard.js';

const batch = { kind: 'batch', id: 'first', items: [{ id: 'item', target: 'archive_draft',
  title: 'Archive draft', summary: 'Move this draft into the archive.', toolId: 'archive_draft',
  facts: [{ label: 'Draft', value: 'Launch notes' }] }] } as const satisfies ApprovalCardRequest;

it('shows action facts and keeps the technical id behind a details toggle', async () => {
  render(<ApprovalCard card={batch} />);
  expect(screen.getByText('Archive draft')).toBeVisible();
  expect(screen.getByText('Move this draft into the archive.')).toBeVisible();
  expect(screen.getByText('Launch notes')).toBeVisible();
  const details = screen.getByText('Technical details').closest('details');
  expect(details).not.toHaveAttribute('open');
  await userEvent.click(screen.getByText('Technical details'));
  expect(details).toHaveAttribute('open');
  expect(screen.getByText('archive_draft')).toBeVisible();
});

it('renders the entire reviewed body in a keyboard-focusable region', () => {
  const body = 'x'.repeat(47_995) + '\nEnd.';
  const detail = { label: 'Message body', value: body };
  const card = readApprovalCardRequest({ value: { ...batch, items: [{ ...batch.items[0], detail }] } });
  expect(card).toBeDefined();
  render(<ApprovalCard card={card!} />);
  const review = screen.getByRole('region', { name: 'Message body' });
  expect(review).toHaveAttribute('tabindex', '0');
  expect(review.querySelector('.jini-approval-detail-value')?.textContent).toBe(body);
});

function ReopenFixture({ onAnswer, check }: {
  onAnswer: NonNullable<ApprovalCardProps['onAnswer']>; check: (required: { cardId: string }) => void;
}) {
  const [card, setCard] = useState<ApprovalCardRequest>(batch);
  return <ApprovalCard card={card} expired={card.id === batch.id} onAnswer={onAnswer} onRunAgain={async ({ cardId }) => {
    check({ cardId });
    const fresh = { ...batch, id: 'fresh' };
    setCard(fresh);
    return { status: 'reopened', card: fresh };
  }} />;
}

it('offers Run again without answering and waits for a human decision on the fresh card', async () => {
  const onAnswer = vi.fn(async () => true);
  const check = vi.fn();
  render(<ReopenFixture onAnswer={onAnswer} check={check} />);
  expect(screen.getByRole('button', { name: 'Approve all' })).toBeDisabled();
  await userEvent.click(screen.getByRole('button', { name: 'Run again' }));
  expect(check).toHaveBeenCalledExactlyOnceWith({ cardId: 'first' });
  expect(onAnswer).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Run again' })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Approve all' }));
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ cardId: 'fresh',
    answer: { kind: 'batch', decisions: [{ id: 'item', decision: 'allow' }] } });
});

it('shows drift and keeps the expired answer controls disabled', async () => {
  const onAnswer = vi.fn();
  render(<ApprovalCard card={batch} expired onAnswer={onAnswer}
    onRunAgain={async () => ({ status: 'changed', message: 'The draft moved to another folder.' })} />);
  await userEvent.click(screen.getByRole('button', { name: 'Run again' }));
  expect(await screen.findByText('The draft moved to another folder.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Approve all' })).toBeDisabled();
  expect(onAnswer).not.toHaveBeenCalled();
});

it('carries danger through validation and marks only approval controls', () => {
  const card = readApprovalCardRequest({ value: { ...batch, items: [{ ...batch.items[0], danger: true }] } });
  expect(card).toBeDefined();
  render(<ApprovalCard card={card!} />);
  expect(screen.getByRole('button', { name: 'Approve: Archive draft' })).toHaveClass('jini-approval-danger');
  expect(screen.getByRole('button', { name: 'Approve all' })).toHaveClass('jini-approval-danger');
  expect(screen.getByRole('button', { name: 'Deny: Archive draft' })).not.toHaveClass('jini-approval-danger');
});

it('shows the answerable copy in the assigned transcript even before an assistant row exists', () => {
  const pending = { card: batch, onAnswer: vi.fn(async () => true) };
  render(<MessageList messages={[
    { id: 'older', role: 'assistant', content: 'Earlier turn' },
    { id: 'question', role: 'user', content: 'Review the draft' },
  ]} approvalCardsByMessageId={{
    older: [{ card: batch, expired: true }],
    question: [pending, pending],
    'other-thread': [{ card: { ...batch, id: 'foreign' }, onAnswer: pending.onAnswer }],
  }} />);
  expect(screen.getAllByRole('group', { name: 'Review actions' })).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Approve all' })).toBeEnabled();
});

it('resets draft decisions across conversations with matching row and card IDs', async () => {
  const transcript = (conversationId: string) => <MessageList conversationId={conversationId}
    messages={[{ id: 'question', role: 'user', content: 'Review' }]}
    approvalCardsByMessageId={{ question: [{ card: batch, onAnswer: async () => true }] }} />;
  const { rerender } = render(transcript('first'));
  await userEvent.click(screen.getByRole('button', { name: 'Approve: Archive draft' }));
  expect(screen.getByRole('button', { name: 'Submit decisions' })).toBeEnabled();
  rerender(transcript('second'));
  expect(screen.getByRole('button', { name: 'Submit decisions' })).toBeDisabled();
});
