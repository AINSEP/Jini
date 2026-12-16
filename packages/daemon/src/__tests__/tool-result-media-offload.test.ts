import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { ObjectStore } from '@jini-ai/core/object-store';
import type { RunProtocolEvent } from '@jini-ai/protocol';
import { createInMemoryEventLog } from '../event-log.js';
import { createRunLifecycle, type DriverEmittableInput, type RunLifecycleInternalErrorContext } from '../run-lifecycle.js';
import {
  DEFAULT_TOOL_RESULT_MEDIA_MIN_BASE64_CHARS,
  defaultToolResultMediaUrl,
  toolResultMediaKey,
  toolResultMediaType,
  type ToolResultMediaStoreOptions,
} from '../tool-result-media-offload.js';
import { runRoutes } from '../http/runs.js';
import { fakeDaemonRouteHost } from '../http/__tests__/fakes/route-host.js';
import { serveRoutes } from '../http/__tests__/fakes/serve-routes.js';

/** An object store in a Map, recording each put's options, so a test reads back exactly what was saved. */
function memoryStore(overrides: Partial<ObjectStore> = {}): ObjectStore & { readonly objects: Map<string, { bytes: Uint8Array; contentType?: string }> } {
  const objects = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  return {
    objects,
    put: async ({ key, bytes }, options = {}) => {
      objects.set(key, { bytes: Uint8Array.from(bytes), ...(options.contentType === undefined ? {} : { contentType: options.contentType }) });
      return { written: true };
    },
    get: async ({ key }) => objects.get(key)?.bytes ?? null,
    head: async ({ key }) => {
      const object = objects.get(key);
      return object === undefined ? null : { size: object.bytes.byteLength };
    },
    delete: async ({ key }) => { objects.delete(key); },
    ...overrides,
  };
}

/** A screenshot-sized PNG body: random bytes, so a truncated or re-encoded copy cannot compare equal. */
function screenshot(byteLength = 512 * 1024): { bytes: Buffer; base64: string } {
  const bytes = randomBytes(byteLength);
  return { bytes, base64: bytes.toString('base64') };
}

type AgentPayload = Extract<DriverEmittableInput, { event: 'agent' }>['data'];

function toolResult(media: readonly unknown[]): AgentPayload {
  return { type: 'tool_result', toolUseId: 'call-1', content: 'Screenshot taken', media };
}

/** Data a well-typed driver could not send, which the offload must still leave alone if it ever arrives. */
function offShape<T extends DriverEmittableInput['data']>(data: unknown): T {
  return data as T;
}

/** Every string anywhere inside `value`, for the memory-shape check. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value !== null && typeof value === 'object') return Object.values(value).flatMap(strings);
  return [];
}

async function startedRun(options: ToolResultMediaStoreOptions | undefined, onInternalError?: (context: RunLifecycleInternalErrorContext) => void) {
  const eventLog = createInMemoryEventLog({});
  const lifecycle = createRunLifecycle({ eventLog }, {
    ...(options === undefined ? {} : { toolResultMedia: options }),
    ...(onInternalError === undefined ? {} : { onInternalError }),
    slowRunThresholdMs: null,
  });
  await lifecycle.start({ contextRef: 'ctx' }, { runId: 'run-1' });
  const live: RunProtocolEvent[] = [];
  await lifecycle.stream({ runId: 'run-1', onEvent: (event) => live.push(event) });
  const logged = async () => (await eventLog.replay({ runId: 'run-1', afterCursor: null })) as { entries: readonly { event: string; data: unknown }[] };
  return { lifecycle, live, logged };
}

describe('tool-result media offload at RunLifecycle.emit', () => {
  it('logs and streams a large screenshot as a reference, and the store holds the identical bytes', async () => {
    const store = memoryStore();
    const { lifecycle, live, logged } = await startedRun({ store });
    const shot = screenshot();

    const emitted = await lifecycle.emit({ runId: 'run-1', input: { event: 'agent', data: toolResult([{ type: 'image', mimeType: 'image/png', data: shot.base64, title: 'Home page' }]) } });

    const loggedResult = (await logged()).entries.find((entry) => entry.event === 'agent')!.data as { media: Record<string, unknown>[] };
    const [block] = loggedResult.media;
    expect(block).toEqual({ type: 'image', mimeType: 'image/png', url: expect.stringMatching(/^\/api\/runs\/run-1\/media\/[0-9a-f-]{36}\.png$/u), byteLength: shot.bytes.byteLength, title: 'Home page' });
    expect(block).not.toHaveProperty('data');
    // The subscriber (the SSE stream) and emit's return value carry the same reference, never the pixels.
    expect(live.at(-1)?.payload).toEqual(loggedResult);
    expect(emitted.payload).toEqual(loggedResult);

    const mediaId = String(block!.url).split('/').at(-1)!;
    const saved = store.objects.get(toolResultMediaKey({ runId: 'run-1', mediaId })!);
    expect(saved?.contentType).toBe('image/png');
    expect(Buffer.from(saved!.bytes).equals(shot.bytes)).toBe(true);
  });

  it('emits no string longer than 4 KiB for a turn of 80 screenshots and four 4 MiB images', async () => {
    const store = memoryStore();
    const { lifecycle, live, logged } = await startedRun({ store });
    const images = [
      ...Array.from({ length: 80 }, () => ({ type: 'image', mimeType: 'image/jpeg', data: screenshot(64 * 1024).base64 })),
      ...Array.from({ length: 4 }, () => ({ type: 'image', mimeType: 'image/webp', data: screenshot(4 * 1024 * 1024).base64 })),
    ];
    for (const image of images) await lifecycle.emit({ runId: 'run-1', input: { event: 'agent', data: toolResult([image]) } });

    const longest = (events: readonly unknown[]) => Math.max(...events.flatMap(strings).map((text) => text.length));
    expect(longest((await logged()).entries.map((entry) => entry.data))).toBeLessThanOrEqual(4096);
    expect(longest(live.map((event) => event.payload))).toBeLessThanOrEqual(4096);
    expect(store.objects.size).toBe(84);
  });

  it('keeps small, non-raster, malformed and oversized images inline, and every other event untouched', async () => {
    const store = memoryStore();
    const { lifecycle, logged } = await startedRun({ store, maxBytes: 1024 });
    const small = { type: 'image', mimeType: 'image/png', data: screenshot(16).base64 };
    const svg = { type: 'image', mimeType: 'image/svg+xml', data: 'P'.repeat(DEFAULT_TOOL_RESULT_MEDIA_MIN_BASE64_CHARS) };
    const notBase64 = { type: 'image', mimeType: 'image/png', data: '#'.repeat(DEFAULT_TOOL_RESULT_MEDIA_MIN_BASE64_CHARS) };
    const tooBig = { type: 'image', mimeType: 'image/png', data: screenshot(8 * 1024).base64 };
    const text = { type: 'text', text: 'caption' };
    const media = [small, svg, notBase64, tooBig, text];
    await lifecycle.emit({ runId: 'run-1', input: { event: 'agent', data: toolResult(media) } });
    await lifecycle.emit({ runId: 'run-1', input: { event: 'stdout', data: offShape({ media: [tooBig] }) } });
    await lifecycle.emit({ runId: 'run-1', input: { event: 'agent', data: offShape({ type: 'text_delta', delta: 'x', media: [tooBig] }) } });

    const entries = (await logged()).entries.filter((entry) => entry.event !== 'start');
    expect(entries.map((entry) => entry.data)).toEqual([toolResult(media), { media: [tooBig] }, { type: 'text_delta', delta: 'x', media: [tooBig] }]);
    expect(store.objects.size).toBe(0);
  });

  it('changes nothing when the host configured no store', async () => {
    const { lifecycle, logged } = await startedRun(undefined);
    const data = toolResult([{ type: 'image', mimeType: 'image/png', data: screenshot().base64 }]);
    await lifecycle.emit({ runId: 'run-1', input: { event: 'agent', data } });
    expect((await logged()).entries.at(-1)?.data).toEqual(data);
  });

  it('keeps the image inline and reports it when the store write fails', async () => {
    const failure = new Error('disk full');
    const onInternalError = vi.fn();
    const { lifecycle, logged } = await startedRun({ store: memoryStore({ put: async () => { throw failure; } }) }, onInternalError);
    const data = toolResult([{ type: 'image', mimeType: 'image/png', data: screenshot().base64 }]);
    await lifecycle.emit({ runId: 'run-1', input: { event: 'agent', data } });
    expect((await logged()).entries.at(-1)?.data).toEqual(data);
    expect(onInternalError).toHaveBeenCalledWith({ source: 'tool-result-media', runId: 'run-1', error: failure });
  });

  it('keeps the image inline when a write outlives putTimeoutMs, aborting the write', async () => {
    let signal: AbortSignal | undefined;
    const onInternalError = vi.fn();
    const store = memoryStore({ put: (_required, options) => { signal = options?.signal; return new Promise(() => {}); } });
    const { lifecycle, logged } = await startedRun({ store, putTimeoutMs: 5 }, onInternalError);
    const data = toolResult([{ type: 'image', mimeType: 'image/png', data: screenshot().base64 }]);
    await lifecycle.emit({ runId: 'run-1', input: { event: 'agent', data } });
    expect((await logged()).entries.at(-1)?.data).toEqual(data);
    expect(signal?.aborted).toBe(true);
    expect(onInternalError.mock.calls[0]?.[0]).toMatchObject({ source: 'tool-result-media', error: { name: 'ToolResultMediaTimeout' } });
  });

  it("logs a run's events in emit order while a slow write is in flight", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const inner = memoryStore();
    const store = memoryStore({ put: async (required, options) => { await gate; return inner.put(required, options); } });
    const { lifecycle, logged } = await startedRun({ store });
    const first = lifecycle.emit({ runId: 'run-1', input: { event: 'agent', data: toolResult([{ type: 'image', mimeType: 'image/png', data: screenshot().base64 }]) } });
    const second = lifecycle.emit({ runId: 'run-1', input: { event: 'agent', data: { type: 'text_delta', delta: 'after the screenshot' } } });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect((await logged()).entries.map((entry) => entry.event)).toEqual(['start']);
    release();
    await Promise.all([first, second]);
    expect((await logged()).entries.map((entry) => (entry.data as { type?: string }).type ?? entry.event)).toEqual(['start', 'tool_result', 'text_delta']);
  });

  it("refuses an event whose write finished after the run ended, so 'end' stays last", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const store = memoryStore({ put: async () => { await gate; return { written: true }; } });
    const { lifecycle, logged } = await startedRun({ store });
    const late = lifecycle.emit({ runId: 'run-1', input: { event: 'agent', data: toolResult([{ type: 'image', mimeType: 'image/png', data: screenshot().base64 }]) } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await lifecycle.finish({ runId: 'run-1', status: 'succeeded', code: 0, signal: null, resumable: false });
    release();
    await expect(late).rejects.toThrow(/cannot emit "agent" on terminal run "run-1"/u);
    expect((await logged()).entries.at(-1)?.event).toBe('end');
  });

  it('uses a host urlFor, such as a public store URL', async () => {
    const { lifecycle, logged } = await startedRun({ store: memoryStore(), urlFor: ({ mediaId }) => `https://cdn.example.test/${mediaId}` });
    await lifecycle.emit({ runId: 'run-1', input: { event: 'agent', data: toolResult([{ type: 'image', mimeType: 'IMAGE/JPEG', data: screenshot().base64 }]) } });
    const { media } = (await logged()).entries.at(-1)!.data as { media: { url: string }[] };
    expect(media[0]!.url).toMatch(/^https:\/\/cdn\.example\.test\/[0-9a-f-]{36}\.jpg$/u);
  });
});

describe('media keys and ids', () => {
  const mediaId = '0f8fad5b-d9cb-469f-a165-70867728950e.webp';
  it('keys a media id under its URI-encoded run, and refuses ids that could climb out', () => {
    expect(toolResultMediaKey({ runId: 'a/b', mediaId })).toBe(`tool-result-media/a%2Fb/${mediaId}`);
    expect(toolResultMediaKey({ runId: '..', mediaId })).toBeUndefined();
    expect(toolResultMediaKey({ runId: '.', mediaId })).toBeUndefined();
    expect(toolResultMediaKey({ runId: '', mediaId })).toBeUndefined();
    expect(toolResultMediaKey({ runId: 'r', mediaId: '../x.png' })).toBeUndefined();
    expect(toolResultMediaKey({ runId: 'r', mediaId: '0f8fad5b-d9cb-469f-a165-70867728950e.svg' })).toBeUndefined();
  });
  it('serves only the four raster types, read from the extension', () => {
    expect(toolResultMediaType({ mediaId })).toBe('image/webp');
    expect(toolResultMediaType({ mediaId: mediaId.replace('.webp', '.jpg') })).toBe('image/jpeg');
    expect(toolResultMediaType({ mediaId: mediaId.replace('.webp', '.html') })).toBeUndefined();
  });
  it('builds the default same-origin URL', () => {
    expect(defaultToolResultMediaUrl({ runId: 'a b', mediaId })).toBe(`/api/runs/a%20b/media/${mediaId}`);
  });
});

describe('GET /api/runs/:runId/media/:mediaId', () => {
  function serve(toolResultMedia: { store: ObjectStore } | undefined) {
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) }, toolResultMedia === undefined ? {} : { toolResultMedia });
    const host = fakeDaemonRouteHost();
    const routes = runRoutes({ deps: { lifecycle, ...(toolResultMedia === undefined ? {} : { toolResultMedia }) }, host });
    return { lifecycle, host, fetch: serveRoutes({ routes }) };
  }

  it('serves the referenced bytes unchanged, as a sandboxed, immutable image', async () => {
    const store = memoryStore();
    const { lifecycle, fetch } = serve({ store });
    await lifecycle.start({ contextRef: 'ctx' }, { runId: 'run-1' });
    const shot = screenshot();
    const event = await lifecycle.emit({ runId: 'run-1', input: { event: 'agent', data: toolResult([{ type: 'image', mimeType: 'image/png', data: shot.base64 }]) } });
    const url = (event.payload as { media: { url: string }[] }).media[0]!.url;

    const response = await fetch(new Request(`http://local${url}`));
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer()).equals(shot.bytes)).toBe(true);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      'content-type': 'image/png',
      'content-length': String(shot.bytes.byteLength),
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cache-control': 'private, max-age=31536000, immutable',
    });
  });

  it('answers 404 for an unknown object, an unsafe id, or a host with no store', async () => {
    const known = '0f8fad5b-d9cb-469f-a165-70867728950e.png';
    const { fetch } = serve({ store: memoryStore() });
    for (const path of [`/api/runs/run-1/media/${known}`, '/api/runs/run-1/media/..%2Fsecret.png', '/api/runs/run-1/media/0f8fad5b-d9cb-469f-a165-70867728950e.svg']) {
      const response = await fetch(new Request(`http://local${path}`));
      expect(response.status).toBe(404);
    }
    const unconfigured = serve(undefined);
    expect((await unconfigured.fetch(new Request(`http://local/api/runs/run-1/media/${known}`))).status).toBe(404);
  });

  it('reports a store read failure and answers with the generic error, not the store text', async () => {
    const failure = new Error('bucket credentials expired at /secret/path');
    const { fetch, host } = serve({ store: memoryStore({ get: async () => { throw failure; } }) });
    const response = await fetch(new Request('http://local/api/runs/run-1/media/0f8fad5b-d9cb-469f-a165-70867728950e.png'));
    expect(response.status).toBe(500);
    const body = await response.text();
    expect(body).toContain('The image could not be read from the media store.');
    expect(body).not.toContain('/secret/path');
    expect(host.reports).toEqual([expect.objectContaining({ logSource: 'run-media', report: { source: 'run-media', runId: 'run-1', error: failure } })]);
  });
});
