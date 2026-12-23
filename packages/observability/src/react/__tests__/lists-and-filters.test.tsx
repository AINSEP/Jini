// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gapRows } from '../log-panels.js';
import { ObservabilityPage } from '../page.js';

afterEach(cleanup);

const gap = (id: string, at: string, gapLine: string | null) =>
  ({ type: 'tool_gap' as const, id, at, runId: 'r1', chatId: 'c1', provider: 'agent', toolUsed: 'shell', summary: 'ran a command', gapLine });

describe('the host\'s own reads', () => {
  it('keeps the later entry of a missing tool, and only the time range', () => {
    const rows = gapRows(
      [gap('a', '2026-01-02T00:00:00Z', null), gap('a', '2026-01-02T00:00:00Z', 'no tool to resize'), gap('old', '2020-01-01T00:00:00Z', null)],
      { since: Date.parse('2026-01-01T00:00:00Z') },
    );
    expect(rows).toEqual({ rows: [gap('a', '2026-01-02T00:00:00Z', 'no tool to resize')], truncated: false });
  });

  it('asks the log reader for the level picked, and says when nothing matches', async () => {
    const readServerLogs = vi.fn(async () => ({ entries: [], matched: 0, buffered: 0, truncated: false, capturing: true }));
    render(<ObservabilityPage data={{ readServerLogs }} />);
    await screen.findByText('No server logs in this time range.');
    fireEvent.change(screen.getByRole('combobox', { name: 'Level' }), { target: { value: 'error' } });
    expect(await screen.findByText('Nothing matches this filter in this time range.')).toBeDefined();
    expect(readServerLogs).toHaveBeenLastCalledWith(expect.objectContaining({ level: 'error' }));
  });

  it('keeps the other choices while one job state is picked', async () => {
    const job = (jobId: string, state: 'failed' | 'succeeded') => ({
      kind: 'job_run' as const, at: 2, jobId, name: jobId, queue: null, state, attempt: 1, maxAttempts: null, enqueuedAt: 1,
      startedAt: 1, endedAt: 2, errorCode: null, stuck: false, waitedMs: 0,
    });
    const readJobs = vi.fn(async ({ states }: { states?: readonly string[] }) => ({
      rows: [job('one', 'failed'), job('two', 'succeeded')].filter(row => states?.includes(row.state) ?? true), truncated: false,
    }));
    render(<ObservabilityPage data={{ readJobs }} />);
    const select = await screen.findByRole('combobox', { name: 'State' });
    fireEvent.change(select, { target: { value: 'failed' } });
    await vi.waitFor(() => expect(screen.queryByText('two')).toBeNull());
    expect(screen.getAllByText('no reason given').length).toBeGreaterThan(0);
    expect([...select.querySelectorAll('option')].map(option => option.value)).toEqual(['', 'failed', 'succeeded']);
  });
});
