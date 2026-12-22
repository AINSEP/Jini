// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { LoadFailureNotice } from '../LoadFailureNotice.js';

test('retries once at a time, keeps focus on the button and copies the reference', async () => {
  let settle = () => {};
  const onRetry = vi.fn(() => new Promise<void>((resolve) => { settle = resolve; }));
  const writeText = vi.fn(async (_required: { text: string }) => {});
  render(<LoadFailureNotice message="Could not load the list." onRetry={onRetry} retryLabel="Try again" retryingLabel="Trying again"
    reference={{ id: 'ref-1', label: 'Reference', copy: 'Copy', copied: 'Copied', copyFailed: 'Could not copy' }} clipboard={{ writeText }} />);
  const button = screen.getByRole('button', { name: 'Try again' });
  const firstMessage = screen.getByText('Could not load the list.');
  button.focus();
  await act(async () => { button.click(); button.click(); });
  expect(onRetry).toHaveBeenCalledTimes(1);
  expect(button.getAttribute('aria-disabled')).toBe('true');
  expect(button.textContent).toBe('Trying again');
  await act(async () => { settle(); });
  expect(button.textContent).toBe('Try again');
  expect(document.activeElement).toBe(button);
  expect(screen.getByRole('alert').textContent).toBe('Could not load the list.');
  expect(screen.getByText('Could not load the list.')).not.toBe(firstMessage);
  await act(async () => { screen.getByRole('button', { name: 'Copy' }).click(); });
  expect(writeText).toHaveBeenCalledWith({ text: 'ref-1' });
  expect(screen.getByText('Copied')).toBeTruthy();
});

test("shows the server's reason inside the same alert as what failed", () => {
  render(<LoadFailureNotice message="Could not load the list." detail="Database is locked (STORE_BUSY)"
    onRetry={() => {}} retryLabel="Try again" retryingLabel="Trying again" />);
  expect(screen.getByRole('alert').textContent).toBe('Could not load the list.Database is locked (STORE_BUSY)');
});
