import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../../core/index.js';
import { MessageRow } from '../MessageRow.js';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const turn: ChatMessage = { id: 'clock', role: 'assistant', content: '', runStatus: 'running' };

it('keeps the clock when the run id arrives mid-turn, and restarts it only for another run', () => {
  const { rerender } = render(<MessageRow message={turn} runStreaming />);
  act(() => { vi.advanceTimersByTime(5_000); });
  rerender(<MessageRow message={{ ...turn, runId: 'run-1' }} runStreaming />);
  expect(screen.getByText('Thinking… 5 s')).toBeInTheDocument();
  rerender(<MessageRow message={{ ...turn, runId: 'run-2' }} runStreaming />);
  expect(screen.getByText('Thinking… 0 s')).toBeInTheDocument();
});

it('keeps the clock across a paused stream of a reply that already has content', () => {
  const written: ChatMessage = { ...turn, runId: 'run-1', content: 'Half', events: [{ kind: 'tool_use', id: 't1', name: 'Bash', input: {} }] };
  const { rerender, container } = render(<MessageRow message={written} runStreaming />);
  act(() => { vi.advanceTimersByTime(20_000); });
  rerender(<MessageRow message={written} runStreaming={false} />);
  expect(container.querySelector('.jini-run-activity')).toBeNull();
  act(() => { vi.advanceTimersByTime(5_000); });
  rerender(<MessageRow message={written} runStreaming />);
  expect(screen.getByText('Running Bash… 25 s')).toBeInTheDocument();
});
