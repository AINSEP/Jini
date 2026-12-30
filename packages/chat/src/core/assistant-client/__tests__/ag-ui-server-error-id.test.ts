import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { expect, test, vi } from 'vitest';
import { createAgUiRunClient, type AgUiClientPorts } from '../ag-ui-transport.js';

const ID = 'ERR-abcd-abcd-abcd-abcd';
const names = { usage: 'u', status: 's', extensionPrefix: 'x.' };

async function failedStart(ports: Partial<AgUiClientPorts>) {
  const { reporter, reports } = createRecordingReporter({ ids: ['ERR-1111-1111-1111-0001'], iso: '2026-01-01T00:00:00.000Z' });
  const client = createAgUiRunClient({ ports: { endpoint: '/agent', runIdPrefix: 'ag-', customEventNames: names,
    mintId: () => 'id', reporter, ...ports } });
  const handlers = { onEvent: vi.fn(), onDone: vi.fn(), onError: vi.fn() };
  const error = await client.startAgUiRun({ input: { history: [], signal: new AbortController().signal }, handlers })
    .then(() => handlers.onError.mock.calls[0]?.[0], (refused: unknown) => refused) as Error & { errorId?: string };
  return { error, reports, handlers };
}

test.each([
  ['a refused start', async () => new Response(JSON.stringify({ error: { message: 'private refusal', errorId: ID } }), { status: 500 })],
  ['a run error frame', async () => new Response(`data: {"type":"RUN_ERROR","message":"The run failed. Try again.","errorId":"${ID}"}\n\n`)],
] as const)('keeps the server error id from %s', async (_name, fetch) => {
  const { error } = await failedStart({ fetch });
  expect(error.errorId).toBe(ID);
  expect(error.message).toContain(`(error ${ID})`);
  expect(error.message).not.toContain('private refusal');
});

test('keeps the server error id from a custom agent failure and reports under it', async () => {
  const failure = Object.assign(new Error('socket reset'), { payload: { errorId: ID } });
  const { error, reports } = await failedStart({ createAgent: () => ({
    abortController: new AbortController(), abortRun: () => {},
    run: () => ({ subscribe: (observer: { error(value: unknown): void }) => { queueMicrotask(() => observer.error(failure)); return {}; } }),
  }) });
  expect(error.errorId).toBe(ID);
  expect(error.message).toBe(`The assistant connection stopped. Send the message again. (error ${ID})`);
  expect(reports).toHaveLength(1);
  expect(JSON.stringify(reports[0])).toContain(ID);
});
