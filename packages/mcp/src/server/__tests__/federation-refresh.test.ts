import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { pollRunFederatedIds } from '../federation-refresh.js';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function setup(answers: Array<readonly string[] | number | Error>) {
  const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
    const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
    if (answer instanceof Error) throw answer;
    return typeof answer === 'number' ? new Response('{}', { status: answer }) : Response.json({ toolIds: answer });
  });
  const refresh = vi.fn(async (_ids: readonly string[]) => {});
  const controller = new AbortController();
  pollRunFederatedIds({ resolveBaseUrl: async () => 'http://127.0.0.1:1/', headers: { Authorization: 'Bearer run' }, fetchImpl: fetchImpl as typeof fetch },
    { intervalMs: 10 })(refresh, controller.signal);
  const ticks = async (count: number) => { for (let i = 0; i < count; i += 1) await vi.advanceTimersByTimeAsync(10); };
  return { fetchImpl, refresh, controller, ticks };
}

it('asks with the run credential and reports only changes after the first answer', async () => {
  const { fetchImpl, refresh, ticks } = setup([['mcp__a__x'], ['mcp__a__x'], ['mcp__b__y', 'mcp__a__x'], ['mcp__a__x', 'mcp__b__y']]);
  await ticks(5);
  expect(refresh.mock.calls).toEqual([[['mcp__b__y', 'mcp__a__x']]]);
  expect(fetchImpl.mock.calls[0]![0]).toBe('http://127.0.0.1:1/api/run-tools/federated');
  expect(fetchImpl.mock.calls[0]![1]!.headers).toEqual({ Authorization: 'Bearer run' });
});

it('keeps asking after a dropped request, a server fault or a failed refresh', async () => {
  const { refresh, ticks } = setup([[], new Error('offline'), 500, ['mcp__a__x']]);
  refresh.mockRejectedValueOnce(new Error('notify failed'));
  await ticks(6);
  expect(refresh.mock.calls).toEqual([[['mcp__a__x']], [['mcp__a__x']]]);
});

it.each([401, 403, 404])('stops for good on %i', async status => {
  const { fetchImpl, ticks } = setup([status]);
  await ticks(4);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

it('stops when the client disconnects', async () => {
  const { fetchImpl, controller, ticks } = setup([[]]);
  await ticks(1);
  controller.abort();
  const calls = fetchImpl.mock.calls.length;
  await ticks(4);
  expect(fetchImpl).toHaveBeenCalledTimes(calls);
});
