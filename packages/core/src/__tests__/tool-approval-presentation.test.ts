import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { describeToolApprovalAsync, type ToolApprovalDescriber } from '../tool-approval-presentation.js';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const fallback = { toolId: 'mail_send', title: 'Send', summary: 'Send a message', facts: [{ label: 'Kind', value: 'mail' }] };
const present = (describe: ToolApprovalDescriber, options?: { signal?: AbortSignal }) =>
  describeToolApprovalAsync({ input: { id: 1 }, principalId: 'owner', describe, fallback }, options);

it('adds the looked-up summary and facts after the required ones, for the owner of the card', async () => {
  const input = { id: 1 };
  const describe = vi.fn<ToolApprovalDescriber>(async (required) => {
    (required.input as { id: number }).id = 99;
    return { summary: 'Send to Ada', facts: [{ label: 'To', value: 'Ada' }] };
  });
  await expect(describeToolApprovalAsync({ input, principalId: 'owner', describe, fallback })).resolves.toEqual({
    ...fallback, summary: 'Send to Ada', facts: [{ label: 'Kind', value: 'mail' }, { label: 'To', value: 'Ada' }],
  });
  expect(describe.mock.calls[0]![0].principalId).toBe('owner');
  // The lookup only ever holds a copy of what will run.
  expect(input).toEqual({ id: 1 });
});

it('falls back when the lookup fails or has no summary', async () => {
  await expect(present(async () => { throw new Error('directory: ada@example.test'); })).resolves.toBe(fallback);
  await expect(present(async () => ({ summary: '  ' }))).resolves.toBe(fallback);
});

it('stops waiting for a lookup that never answers and withdraws it', async () => {
  let asked!: AbortSignal;
  const shown = present(({ signal }) => { asked = signal; return new Promise(() => undefined); });
  await vi.advanceTimersByTimeAsync(1_499);
  expect(asked.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await expect(shown).resolves.toBe(fallback);
  expect(asked.aborted).toBe(true);
});

it('ends with the card, and asks nothing for a card that is already gone', async () => {
  const card = new AbortController();
  const shown = present(() => new Promise(() => undefined), { signal: card.signal });
  card.abort();
  await expect(shown).resolves.toBe(fallback);
  expect(vi.getTimerCount()).toBe(0);
  const describe = vi.fn<ToolApprovalDescriber>();
  await expect(present(describe, { signal: card.signal })).resolves.toBe(fallback);
  expect(describe).not.toHaveBeenCalled();
});
