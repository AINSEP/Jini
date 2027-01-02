/** @file A page's error keeps who it is on the way to the server: name, code, causes and shown ID. */
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import type { ErrorReport, ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { redactThrownText } from '@jini-ai/core/redaction';
import { createBrowserObservabilityPort } from '../../browser.js';
import { rebuiltError } from '../../browser-error.js';
import { batchCheck } from '../browser-events.js';
import { deliverBatch } from '../browser-deliver.js';

const id = 'ERR-1a2b-3c4d-5e6f-7a8b';

async function sent(error: unknown, incidentId?: string) {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  const browser = createBrowserObservabilityPort({ path: '/telemetry' }, { fetch: send });
  browser.reportError({ error, context: { operation: 'save', attributes: { 'page.route': '/posts/:id' }, ...(incidentId ? { incidentId } : {}) } });
  await browser.flush();
  return JSON.parse(String(send.mock.calls[0]?.[1]?.body)) as unknown;
}

async function reported(batch: unknown): Promise<ErrorReport> {
  const reportError = vi.fn<(report: ErrorReport) => boolean>(() => true);
  await deliverBatch({ observability: { reportError } as unknown as ObservabilityPort, errorOrigin: 'page', now: () => 0 },
    batchCheck(() => 0)(batch, 'events'));
  return reportError.mock.calls[0]![0];
}

it('rebuilds the name, code, causes and grouped errors, from another window too', async () => {
  const cause = runInNewContext('Object.assign(new RangeError("too far"), { code: "E_RANGE" })') as unknown;
  const member = new TypeError('one of many');
  const error = Object.assign(new TypeError('save failed', { cause }), { code: 'E_SAVE', errors: [member] });
  const report = await reported(await sent(error));
  expect(report.context).toMatchObject({ origin: 'page', attributes: { 'page.route': '/posts/:id' } });
  expect(report.error).toMatchObject({
    name: 'TypeError', code: 'E_SAVE', message: 'save failed',
    cause: { name: 'RangeError', code: 'E_RANGE', message: 'too far', stack: expect.stringContaining('too far') },
    errors: [{ name: 'TypeError', message: 'one of many' }],
  });
});

it('keeps the ID the page showed, and never asks to replace a saved row', async () => {
  const report = await reported(await sent(new Error('boom'), id));
  expect(report.context).toMatchObject({ incidentId: id, keepExisting: true });
});

it.each(['ERR-0000-0000-0000-0000', 'not an id'])('does not use %s as an ID', async shown => {
  const report = await reported([{ type: 'error', error: { message: 'boom' }, context: { operation: 'save', incidentId: shown } }]);
  expect(report.context.incidentId).toMatch(/^ERR-/);
  expect(report.context.incidentId).not.toBe(shown);
});

it('cuts a chain at the limit, marks the saved report and keeps the rest of the batch', async () => {
  let error: Record<string, unknown> = { message: 'root', name: 'not a name', code: 7 };
  for (let depth = 0; depth < 7; depth += 1) error = { message: 'wrapper', cause: error };
  const reportError = vi.fn<(report: ErrorReport) => boolean>(() => true);
  const context = { operation: 'save' };
  const receipts = await deliverBatch({ observability: { reportError } as unknown as ObservabilityPort, errorOrigin: 'page', now: () => 0 },
    batchCheck(() => 0)([{ type: 'error', error, context }, { type: 'error', error: { message: 'next', name: 'no label' }, context }], 'events'));
  expect(receipts).toHaveLength(2);
  const [deep, next] = reportError.mock.calls.map(([report]) => report);
  let link = deep!.error as Error;
  let depth = 0;
  while (link.cause instanceof Error) { link = link.cause; depth += 1; }
  expect(depth).toBe(5);
  expect(deep!.context.attributes).toEqual({ 'error.causes_cut': 'true' });
  expect((next!.error as Error).name).toBe('Error');
  expect(next!.context.attributes).toEqual({});
});

it('cuts grouped errors at the total limit', () => {
  const errors = Array.from({ length: 12 }, (_, index) => ({ message: `member ${index}` }));
  const [event] = batchCheck(() => 0)([{ type: 'error', error: { message: 'many', errors }, context: { operation: 'save' } }], 'events');
  expect(event).toMatchObject({ error: { causesCut: true } });
  expect(event?.type === 'error' && event.error.errors).toHaveLength(8);
});

it('keeps no text from a sent stack that opens with more than the name and message', () => {
  const stack = 'Letter: ordinary words from a page: Delivery failed\n    at send (https://app.invalid/a.js:1:2)';
  const kept = redactThrownText({ error: rebuiltError({ name: 'Letter', message: 'Delivery failed', stack }) });
  expect(kept.stack).toBe('Error: Delivery failed\n    at send (https://app.invalid/a.js:1:2)');
});

it('exposes structured browser reasons and source frames without private text or directories', async () => {
  const cause = Object.assign(new RangeError('private detail'), { code: 'E_RANGE' });
  cause.stack = 'RangeError: private detail\n    at save (https://example.invalid/private/bundle.js?token=hidden:42:5)';
  const failure = new TypeError('private detail', { cause });
  failure.stack = 'TypeError: private detail\n    at render (file:///personal/folder/app.js:14:2)';
  const batch = await sent(failure);
  const { context } = await reported(batch);
  expect(context.browserReasons).toEqual([
    { errorType: 'TypeError', errorCode: null, locations: [{ functionName: 'render', file: 'app.js', line: 14 }] },
    { errorType: 'RangeError', errorCode: 'E_RANGE', locations: [{ functionName: 'save', file: 'bundle.js', line: 42 }] },
  ]);
  expect(JSON.stringify(batch)).not.toMatch(/personal|folder|hidden/);
  expect(JSON.stringify(context.browserReasons)).not.toMatch(/private|hidden|personal|folder/);
});

const TITLE = 'Error: boom';
/** One engine's stack for an error that says `boom`, and the frames the page must send for it. */
const ENGINE_STACKS: readonly [engine: string, stack: string, frames: readonly string[]][] = [
  ['Chromium', [TITLE,
    '    at render (https://app.invalid/assets/app.js:10:2)',
    '    at Object.<anonymous> (https://app.invalid/assets/app.js?v=3:11:2)',
    '    at new Editor (https://app.invalid/assets/editor-4f2a.js:12:2)',
    '    at new <anonymous> (https://app.invalid/assets/app.js:13:2)',
    '    at Proxy.run [as start] (https://app.invalid/assets/app.js:14:2)',
    '    at Store.#load (https://app.invalid/assets/app.js:15:2)',
    '    at get value (https://app.invalid/assets/app.js:16:2)',
    '    at async Promise.all (index 0)',
    '    at async save (https://app.invalid/assets/app.js:17:2)',
    '    at async https://app.invalid/assets/app.js:18:2',
    '    at https://app.invalid/assets/app.js:19:2',
    '    at Array.map (<anonymous>)',
    '    at new Promise (<anonymous>)',
    '    at <anonymous>:20:2',
    '    at https://app.invalid/:21:2',
    '    at HTMLButtonElement.onclick (https://app.invalid/:22:2)',
    '    at eval (eval at load (https://app.invalid/assets/app.js:1:1), <anonymous>:23:2)',
    '    at hook (https://app.invalid/node_modules/.vite/deps/react-dom.js?v=1:24:2)',
    '    at blit (https://app.invalid/draw.wasm:wasm-function[123]:0x4a5b)',
    '    at https://app.invalid/draw.wasm:wasm-function[124]:0x4a5c',
    '    at wasm-function[125]:0x4a5d',
  ].join('\n'), [
    'render (/app.js:10:2)', 'Object.<anonymous> (/app.js:11:2)', 'new Editor (/editor-4f2a.js:12:2)',
    'new <anonymous> (/app.js:13:2)', 'Proxy.run [as start] (/app.js:14:2)', 'Store.#load (/app.js:15:2)',
    'get value (/app.js:16:2)', 'async Promise.all (index 0)', 'async save (/app.js:17:2)', 'async /app.js:18:2',
    '/app.js:19:2', 'Array.map (<anonymous>)', 'new Promise (<anonymous>)', '<anonymous>:20:2', '/<unknown>:21:2',
    'HTMLButtonElement.onclick (/<unknown>:22:2)', 'eval (/<eval>:23:2)', 'hook (/react-dom.js:24:2)',
    'blit (/draw.wasm:wasm-function[123]:0x4a5b)', '/draw.wasm:wasm-function[124]:0x4a5c',
    '<anonymous>:wasm-function[125]:0x4a5d',
  ]],
  ['Firefox', [
    'render@https://app.invalid/assets/app.js:10:2',
    'load/<@https://app.invalid/assets/app.js:11:2',
    'Store.prototype.save@https://app.invalid/assets/app.js:12:2',
    '@https://app.invalid/assets/app.js:13:2',
    'async*start@https://app.invalid/assets/app.js:14:2',
    'promise callback*load/inner@https://app.invalid/assets/app.js:15:2',
    'outer/inner<@https://app.invalid/assets/app.js:18:2',
    'load/<<@https://app.invalid/assets/app.js:19:2',
    'run@https://app.invalid/assets/app.js line 4 > eval:16:2',
    'work@blob:https://app.invalid/3f2c:17:2',
    'blit@https://app.invalid/draw.wasm:wasm-function[123]:0x4a5b', '',
  ].join('\n'), [
    'render (/app.js:10:2)', 'load (/app.js:11:2)', 'Store.prototype.save (/app.js:12:2)', '/app.js:13:2',
    'async start (/app.js:14:2)', 'async load.inner (/app.js:15:2)', 'outer.inner (/app.js:18:2)', 'load (/app.js:19:2)', 'run (/<eval>:16:2)', 'work (/<inline>:17:2)',
    'blit (/draw.wasm:wasm-function[123]:0x4a5b)',
  ]],
  ['Safari', [
    'render@https://app.invalid/assets/app.js:10:2', 'map@[native code]', '[native code]',
    'https://app.invalid/assets/app.js:11:2', '<?>.wasm-function[12]@[wasm code]',
    'global code@https://app.invalid/assets/app.js:12:2', 'module code@https://app.invalid/assets/app.js:13:2',
  ].join('\n'), [
    'render (/app.js:10:2)', 'map (native)', '<anonymous> (native)', '/app.js:11:2', '<?>.wasm-function[12] (native)',
    'global code (/app.js:12:2)', 'module code (/app.js:13:2)',
  ]],
];

function withStack(message: string, stack: string): Error {
  const error = new Error(message);
  error.stack = stack;
  return error;
}

type WireError = { message: string; stack: string; cause?: WireError };
async function wireError(error: unknown): Promise<WireError> {
  const [event] = await sent(error) as [{ error: WireError }];
  return event.error;
}

it.each(ENGINE_STACKS)('sends every %s frame in order, and the route keeps them', async (_engine, stack, frames) => {
  const batch = await sent(withStack('boom', stack));
  const expected = [TITLE, ...frames.map(frame => `    at ${frame}`)].join('\n');
  expect((batch as [{ error: WireError }])[0].error.stack).toBe(expected);
  expect(JSON.stringify(batch)).not.toContain('app.invalid');
  const report = await reported(batch);
  expect((report.error as Error).stack).toBe(expected);
  expect(redactThrownText({ error: report.error }).stack).toBe(expected);
  expect(report.context.browserReasons?.[0]?.locations[0]).toEqual({ functionName: 'render', file: 'app.js', line: 10 });
});

it('sends the frames of a linked error too', async () => {
  const [, stack, frames] = ENGINE_STACKS[1]!;
  const error = withStack('boom', `${TITLE}\n    at new Editor (https://app.invalid/app.js:1:2)`);
  error.cause = withStack('inner', stack);
  const { cause } = await wireError(error);
  expect(cause?.stack).toBe(['Error: inner', ...frames.map(frame => `    at ${frame}`)].join('\n'));
});

it('sends no text from a line that is not a frame, nor from a frame it cannot read', async () => {
  const { stack } = await wireError(withStack('boom', [TITLE,
    '    at first (https://app.invalid/a.js:1:2)',
    'private words on their own',
    '    at private words (https://app.invalid/a.js:2:2)',
    '    at private words with no location',
    '    at read (https://app.invalid/a private file.js:3:2)',
    '    at last [as private words] (https://app.invalid/a.js:4:2)',
    'private@https://app.invalid/a.js:5:2',
  ].join('\n')));
  expect(stack).toBe([TITLE, '    at first (/a.js:1:2)', '    at /a.js:2:2', '    at read (/<unknown>:3:2)', '    at /a.js:4:2'].join('\n'));
});

it('sends no frames that a message only looks like', async () => {
  const shaped = 'lost\n    at new Private (https://app.invalid/private.js:1:2)\nprivate@https://app.invalid/private.js:1:2';
  const chromium = await wireError(withStack(shaped, `Error: ${shaped}\n    at real (https://app.invalid/a.js:3:4)`));
  expect(chromium.stack.split('\n').at(-1)).toBe('    at real (/a.js:3:4)');
  expect(chromium.stack.slice(`Error: ${chromium.message}`.length)).toBe('\n    at real (/a.js:3:4)');
});

it('keeps the getters and setters of a Firefox or Safari stack', async () => {
  const { stack } = await wireError(withStack('boom', [
    'get value@https://app.invalid/a.js:1:2', 'set value@https://app.invalid/a.js:2:2', 'async*get value/<@https://app.invalid/a.js:3:2',
    'get private words@https://app.invalid/a.js:4:2', 'get size@[native code]', 'run@https://app.invalid/a.js:5:2',
  ].join('\n')));
  expect(stack).toBe([TITLE, '    at get value (/a.js:1:2)', '    at set value (/a.js:2:2)', '    at async get value (/a.js:3:2)',
    '    at get size (native)', '    at run (/a.js:5:2)'].join('\n'));
});

it.each(['render', 'r', 'render@https://app.invalid/a.js:1'])('keeps a Firefox or Safari stack whose first frame starts with the message %s', async message => {
  const { stack } = await wireError(withStack(message, 'render@https://app.invalid/a.js:1:2\nrun@https://app.invalid/a.js:2:2'));
  expect(stack.split('\n').slice(1)).toEqual(['    at render (/a.js:1:2)', '    at run (/a.js:2:2)']);
});

it.each(['', '\n    at real (https://app.invalid/a.js:3:4)'])('sends no frame for a message that is a whole line shaped like one, before %j', async rest => {
  const shaped = 'private@https://app.invalid/private.js:1:2';
  const { stack } = await wireError(withStack(shaped, `${shaped}${rest}`));
  expect(stack.split('\n').slice(1)).toEqual(rest ? ['    at real (/a.js:3:4)'] : []);
});

it.each([
  ['a name', '    at new topsecretvalue (https://app.invalid/a.js:1:2)', '    at /a.js:1:2'],
  ['an alias', '    at Proxy.run [as topsecretvalue] (https://app.invalid/a.js:1:2)', '    at /a.js:1:2'],
  ['a file', '    at new Editor (https://app.invalid/topsecretvalue.js:1:2)', '    at new Editor (/<unknown>:1:2)'],
  ['credentials', '    at new Editor (https://user:topsecretvalue@app.invalid/a.js?k=topsecretvalue:1:2)', '    at new Editor (/a.js:1:2)'],
  ['a Firefox name', 'topsecretvalue@https://app.invalid/a.js:1:2', '    at /a.js:1:2'],
  ['a WebAssembly file', '    at blit (https://app.invalid/topsecretvalue.wasm:wasm-function[1]:0x2)', '    at blit (/<unknown>:wasm-function[1]:0x2)'],
])('hides a secret in %s and keeps the frame', async (_where, line, expected) => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  const browser = createBrowserObservabilityPort({ path: '/telemetry' }, { fetch: send, exactSecrets: ['topsecretvalue'] });
  browser.reportError({ error: withStack('boom', line.startsWith(' ') ? `${TITLE}\n${line}` : line), context: { operation: 'save' } });
  await browser.flush();
  const body = String(send.mock.calls[0]?.[1]?.body);
  expect(body).not.toContain('topsecretvalue');
  expect((JSON.parse(body) as [{ error: WireError }])[0].error.stack).toBe(`${TITLE}\n${expected}`);
});

it('cuts a long stack between frames, inside the size limits', async () => {
  const lines = Array.from({ length: 60 }, (_, index) => `    at new Component${index} (https://app.invalid/${'chunk'.repeat(12)}.js:${index + 1}:12345)`);
  const error = withStack('boom', [TITLE, ...lines].join('\n'));
  error.cause = withStack('boom', [TITLE, ...lines].join('\n'));
  const { stack, cause } = await wireError(error);
  for (const [text, limit] of [[stack, 2048], [cause!.stack, 1024]] as const) {
    expect(text.length).toBeLessThanOrEqual(limit);
    expect(text.length).toBeGreaterThan(limit - 120);
    const [, ...kept] = text.split('\n');
    expect(kept.map(line => /^ {4}at new Component(\d+) \(\/[a-z]+\.js:\d+:12345\)$/.exec(line)?.[1])).toEqual(kept.map((_, index) => String(index)));
  }
});
