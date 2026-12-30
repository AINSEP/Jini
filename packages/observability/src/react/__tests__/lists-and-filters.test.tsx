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
      { rangeId: 'all', since: Date.parse('2026-01-01T00:00:00Z') },
    );
    expect(rows).toEqual({ rows: [gap('a', '2026-01-02T00:00:00Z', 'no tool to resize')], truncated: false });
  });

  it('says when there are no logs in the time range', async () => {
    const readServerLogs = async () => ({ entries: [], matched: 0, buffered: 0, truncated: false, capturing: true });
    render(<ObservabilityPage data={{ readServerLogs }} />);
    expect(await screen.findByText('No server logs in this time range.')).toBeDefined();
    expect(screen.queryByRole('combobox', { name: 'Level' })).toBeNull();
  });

  it('asks the log reader for the level picked, and says when nothing matches', async () => {
    const line = { seq: 1, at: '2026-01-01T00:00:00Z', level: 'info' as const, source: 'server' as const, message: 'started' };
    const readServerLogs = vi.fn(async (filters: { level?: string | undefined } = {}) => {
      const entries = filters.level === undefined ? [line] : [];
      return { entries, matched: entries.length, buffered: 1, truncated: false, capturing: true };
    });
    render(<ObservabilityPage data={{ readServerLogs }} />);
    await screen.findByText('started');
    fireEvent.change(screen.getByRole('combobox', { name: 'Level' }), { target: { value: 'error' } });
    expect(await screen.findByText('Nothing matches this filter in this time range.')).toBeDefined();
    expect(readServerLogs).toHaveBeenLastCalledWith(expect.objectContaining({ level: 'error' }));
  });

  it('keeps the other choices while one job state is picked', async () => {
    const job = (jobId: string, state: 'failed' | 'succeeded') => ({
      kind: 'job_run' as const, at: 2, jobId, name: jobId, queue: null, state, attempt: 1, maxAttempts: null, enqueuedAt: 1,
      startedAt: 1, endedAt: 2, errorCode: null, stuck: false, waitedMs: 0,
    });
    const readJobs = vi.fn(async ({ states }: { states?: readonly string[] } = {}) => ({
      rows: [job('one', 'failed'), job('two', 'succeeded')].filter(row => states?.includes(row.state) ?? true), truncated: false,
    }));
    render(<ObservabilityPage data={{ readJobs }} />);
    const select = await screen.findByRole('combobox', { name: 'State' });
    fireEvent.change(select, { target: { value: 'failed' } });
    await vi.waitFor(() => expect(screen.queryByText('two')).toBeNull());
    expect(screen.getAllByText('no reason given').length).toBeGreaterThan(0);
    const every = ['', 'canceled', 'failed', 'interrupted', 'queued', 'running', 'succeeded'];
    expect([...select.querySelectorAll('option')].map(option => option.value)).toEqual(every);
  });

  it('keeps the same select, with every choice, when the filter goes back to all', async () => {
    const run = (runId: string, agentId: string) => ({
      runId, traceId: runId, launchId: null, agentId, provider: null, model: null, startedAt: 1, endedAt: 2, outcome: 'failed' as const,
      usage: null, waitedMs: null, firstReplyMs: null, turns: 1, toolCalls: 0, toolErrors: 0, retries: null, errorCode: null,
    });
    const readAiRuns = vi.fn(async ({ agentId }: { agentId?: string } = {}) => ({
      rows: [run('one', 'alpha'), run('two', 'beta')].filter(row => agentId === undefined || row.agentId === agentId),
      truncated: false,
    }));
    render(<ObservabilityPage data={{ readAiRuns }} />);
    const select = await screen.findByRole('combobox', { name: 'Agent' });
    for (const value of ['alpha', '']) {
      fireEvent.change(select, { target: { value } });
      await vi.waitFor(() => expect(readAiRuns).toHaveBeenLastCalledWith(
        value === '' ? expect.not.objectContaining({ agentId: expect.anything() }) : expect.objectContaining({ agentId: value })));
    }
    expect(screen.getByRole('combobox', { name: 'Agent' })).toBe(select);
    expect([...select.querySelectorAll('option')].map(option => option.value)).toEqual(['', 'alpha', 'beta']);
    fireEvent.change(screen.getByRole('combobox', { name: 'Result' }), { target: { value: 'failed' } });
    await vi.waitFor(() => expect(readAiRuns).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: 'failed' })));
  });
});
