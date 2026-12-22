import { describe, expect, it, vi } from 'vitest';
import { ToolInputError } from '@jini-ai/core';
import { createFrontendRequestCaller } from '../create-frontend-request-caller.js';
const emission = { channel: 'mcp-ui', payload: { resource: { uri: 'ui://confirm/1' } } };
const result = { type: 'result', result: { status: 'completed', output: { clicked: true } } };
const response = (frames: unknown[]) => new Response(frames.map(frame => JSON.stringify(frame)).join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } });

it('sends only the frozen request and renders a streamed card before the final result', async () => {
  let sink!: ReadableStreamDefaultController<Uint8Array>;
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(new ReadableStream({ start(controller) { sink = controller; } })));
  const onSurface = vi.fn();
  const call = createFrontendRequestCaller({ path: '/page-request', fetch, bindToken: () => 'token', onSurface }, { headers: () => ({ 'x-tab-id': 'tab' }) });
  const input = { handle: 'delete' };
  const pending = call({ capabilityId: 'page.click', input, signal: new AbortController().signal });
  input.handle = 'other';
  sink.enqueue(new TextEncoder().encode(JSON.stringify({ type: 'surface', emission }) + '\n'));
  await vi.waitFor(() => expect(onSurface).toHaveBeenCalledWith(emission));
  expect(JSON.parse(fetch.mock.calls[0]![1]!.body as string)).toEqual({ capabilityId: 'page.click', input: { handle: 'delete' }, bindToken: 'token' });
  expect(fetch.mock.calls[0]![1]).toMatchObject({ credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-tab-id': 'tab' } });
  sink.enqueue(new TextEncoder().encode(JSON.stringify(result) + '\n')); sink.close();
  await expect(pending).resolves.toEqual({ clicked: true });
  expect(fetch).toHaveBeenCalledOnce();
});
it.each([
  { frames: [{ type: 'throw', error: { message: 'private transport detail' } }], error: /^The page action could not be executed\.$/ },
  { frames: [{ type: 'throw', error: { name: 'ToolExecutionFailure', code: 'INTERNAL_ERROR', errorId: 'ERR-0170-0000-0000-0000' } }], error: /^The page action could not be executed\. \(error ERR-0170-0000-0000-0000\)$/ },
  { frames: [{ type: 'result', result: { status: 'failed', error: 'private execution detail', errorId: 'ERR-0170-0000-0000-0000' } }], error: /^The page action could not be executed\. \(error ERR-0170-0000-0000-0000\)$/ },
  // 19095714e: the all-zero placeholder is not a real reference, so the copy omits it.
  { frames: [{ type: 'throw', error: { name: 'ToolExecutionFailure', code: 'INTERNAL_ERROR', errorId: 'ERR-0000-0000-0000-0000' } }], error: /^The page action could not be executed\.$/ },
  { frames: [{ type: 'surface', emission }], error: 'outcome is unknown' },
])('fails closed without retries on $error', async ({ frames, error }) => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => response(frames));
  const call = createFrontendRequestCaller({ path: '/page-request', fetch, bindToken: () => 'token', onSurface: vi.fn() });
  await expect(call({ capabilityId: 'page.click', input: {}, signal: new AbortController().signal })).rejects.toThrow(error);
  expect(fetch).toHaveBeenCalledOnce();
});
it('refuses a missing current token without dispatching', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const call = createFrontendRequestCaller({ path: '/page-request', fetch, bindToken: () => undefined, onSurface: vi.fn() });
  await expect(call({ capabilityId: 'page.click', input: {}, signal: new AbortController().signal })).rejects.toThrow('attached');
  expect(fetch).not.toHaveBeenCalled();
});
it.each([401, 403])('returns fixed, typed authentication guidance on HTTP %s and preserves the signal', async status => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ error: 'private authentication details' }, { status }));
  const signal = new AbortController().signal;
  const call = createFrontendRequestCaller({ path: '/page-request', fetch, bindToken: () => 'token', onSurface: vi.fn() });
  const pending = call({ capabilityId: 'page.click', input: {}, signal });
  await expect(pending).rejects.toBeInstanceOf(ToolInputError);
  await expect(pending).rejects.toHaveProperty('message', 'Sign in to request this page action.');
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0]![1]!.signal).toBe(signal);
});

it('returns typed binding guidance from a streamed refusal without executing again', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => response([
    { type: 'throw', error: { name: 'ToolInputError', message: 'Reopen the assistant in this tab to request the page action again.' } },
  ]));
  const onSurface = vi.fn();
  const call = createFrontendRequestCaller({ path: '/page-request', fetch, bindToken: () => 'token', onSurface });
  const pending = call({ capabilityId: 'page.click', input: {}, signal: new AbortController().signal });
  await expect(pending).rejects.toBeInstanceOf(ToolInputError);
  await expect(pending).rejects.toHaveProperty('message', 'Reopen the assistant in this tab to request the page action again.');
  expect(fetch).toHaveBeenCalledOnce();
  expect(onSurface).not.toHaveBeenCalled();
});

it('ignores unknown and empty surface frames, then returns the single completed output', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => response([{ type: 'heartbeat' }, { type: 'surface' }, result]));
  const onSurface = vi.fn();
  const call = createFrontendRequestCaller({ path: '/page-request', fetch, bindToken: () => 'fresh', onSurface });
  const signal = new AbortController().signal;
  await expect(call({ capabilityId: 'page.click', input: { handle: 'ok' }, signal })).resolves.toEqual({ clicked: true });
  expect(onSurface).not.toHaveBeenCalled();
  expect(fetch.mock.calls).toEqual([['/page-request', {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
    body: '{"capabilityId":"page.click","input":{"handle":"ok"},"bindToken":"fresh"}', signal,
  }]]);
});

it.each([
  { frames: [result, { ...result, result: { status: 'completed', output: { clicked: false } } }], message: 'The page action returned more than one result.' },
  { frames: [{ type: 'throw', error: {} }], message: 'The page action could not be executed.' },
  { frames: [{ type: 'result', result: { status: 'denied' } }], message: 'The page action was denied.' },
  { frames: [{ type: 'result' }], message: 'The page action was not completed.' },
])('refuses an ambiguous execution: $message', async ({ frames, message }) => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => response(frames));
  const call = createFrontendRequestCaller({ path: '/page-request', fetch, bindToken: () => 'token', onSurface: vi.fn() });
  await expect(call({ capabilityId: 'page.click', input: {}, signal: new AbortController().signal })).rejects.toThrow(message);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('uses the HTTP status when a refused request has no error text', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({}, { status: 429 }));
  const call = createFrontendRequestCaller({ path: '/page-request', fetch, bindToken: () => 'token', onSurface: vi.fn() });
  await expect(call({ capabilityId: 'page.click', input: {}, signal: new AbortController().signal }))
    .rejects.toThrow('The page request was refused (HTTP 429).');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each([
  { type: 'result', result: { status: 'failed', errorKind: 'forbidden', error: 'You are not allowed to do this. Required permission: page.write.' } },
  { type: 'throw', error: { name: 'ClientFacingError', code: 'FORBIDDEN', message: 'You are not allowed to do this. Required permission: page.write.' } },
])('surfaces a permission refusal from a $type frame without validation guidance', async frame => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => response([frame]));
  const call = createFrontendRequestCaller({ path: '/page-request', fetch, bindToken: () => 'token', onSurface: vi.fn() });
  const settled = call({ capabilityId: 'page.click', input: {}, signal: new AbortController().signal });
  await expect(settled).rejects.toHaveProperty('message', 'You are not allowed to do this. Required permission: page.write.');
  await expect(settled).rejects.not.toBeInstanceOf(ToolInputError);
  expect(fetch).toHaveBeenCalledOnce();
});
