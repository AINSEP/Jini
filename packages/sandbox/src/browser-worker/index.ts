/**
 * @experimental Browser-only. Opaque origin and timeouts do not provide CPU or memory
 * quotas or eliminate covert channels. Never supply secrets or trust replies as authority.
 */
export type WorkerFetchRequest = {
  method: 'GET' | 'POST';
  path: string;
  body: string;
  contentType: 'application/json' | 'text/plain';
};

type Reply = Pick<WorkerFetchRequest, 'body' | 'contentType'> & { status: number };
type Options = { signal?: AbortSignal };
type Boot = { document: Document; source: string; title: string; bootMs: number; requestMs: number };

/** @experimental Treat response bodies as data. Never render them as HTML. */
export interface BrowserFetchWorker {
  request(input: WorkerFetchRequest, options?: Options): Promise<Reply>;
  dispose(): void;
}

// Only fixed code enters srcdoc. Install the private receiver before the classic bundle.
// The frame ignores worker-global postMessage traffic, including purported ready messages.
const PRELUDE = String.raw`
'use strict';
// Global function declarations in a classic script are hoisted. Use the intrinsic
// object constructor and the script global even if the bundle shadows Object or self.
{
  const intrinsic = ({}).constructor;
  const blocked = { value: undefined, configurable: false, writable: false };
  for (const name of ['importScripts', 'Worker', 'SharedWorker']) {
    for (let owner = intrinsic.getPrototypeOf(this); owner; owner = intrinsic.getPrototypeOf(owner)) {
      if (intrinsic.hasOwn(owner, name)) intrinsic.defineProperty(owner, name, blocked);
    }
    intrinsic.defineProperty(this, name, blocked);
  }
}
(() => {
  async function text(response) {
    if (!response.body) return '';
    const reader = response.body.getReader();
    const bytes = new Uint8Array(65536);
    let length = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.byteLength > bytes.length - length) throw Error();
        bytes.set(value, length);
        length += value.byteLength;
      }
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, length));
    } finally {
      reader.releaseLock();
    }
  }

  async function respond({ data, ports }) {
    const reply = ports[0];
    try {
      const request = new Request('https://app.invalid' + data.path, {
        method: data.method, credentials: 'omit', headers: { 'Content-Type': data.contentType },
        body: data.method === 'POST' ? data.body : undefined
      });
      const response = await app.default.fetch(request);
      if (!(response instanceof Response)) throw Error();
      const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      reply.postMessage({ status: response.status, contentType, body: await text(response) });
    } catch {
      reply.postMessage(null);
    } finally {
      reply.close();
    }
  }

  self.addEventListener('message', function init(event) {
    if (!event.isTrusted || event.ports.length !== 1) return;
    event.stopImmediatePropagation();
    self.removeEventListener('message', init, true);
    const port = event.ports[0];
    if (typeof app?.default?.fetch !== 'function') return port.postMessage('failed');
    port.onmessage = respond;
    port.onmessageerror = () => port.postMessage('failed');
    port.postMessage('ready');
  }, true);
})();
`;

const HARNESS = `
;if (typeof app.default?.fetch !== 'function') throw Error();
`;

// The broker never transfers a host reply port to the worker. Each direction has a
// private port pair so cancellation needs no identifier and late messages are inert.
const BROKER = String.raw`
function validStatus(status, body) {
  if (!Number.isInteger(status) || status < 200 || status > 599) return false;
  if (status >= 300 && status < 400) return false;
  return !body || (status !== 204 && status !== 205);
}
function valid(data) {
  if (!data || typeof data !== 'object') return false;
  const { status, contentType, body } = data;
  if (contentType !== 'text/plain' && contentType !== 'application/json') return false;
  if (typeof body !== 'string' || body.length > 65536 || new TextEncoder().encode(body).length > 65536) return false;
  return validStatus(status, body);
}
function boot(event) {
  if (event.source !== parent || event.ports.length !== 1 || typeof event.data !== 'string') return;
  removeEventListener('message', boot);
  const host = event.ports[0];
  const pending = new Set();
  let worker, url, control;
  function revoke() {
    if (url) URL.revokeObjectURL(url);
    url = undefined;
  }
  function stop() {
    removeEventListener('pagehide', stop);
    worker?.terminate();
    revoke();
    control?.close();
    for (const close of pending) close();
    host.close();
  }
  function fault() {
    host.postMessage('failed');
    stop();
  }
  function forward({ data, ports }) {
    if (data === 'dispose') return stop();
    const target = ports[0];
    const { port1, port2 } = new MessageChannel();
    function close() {
      pending.delete(close);
      port1.close();
      target.close();
    }
    pending.add(close);
    target.onmessage = close;
    target.onmessageerror = port1.onmessageerror = fault;
    port1.onmessage = ({ data }) => {
      if (!pending.has(close)) return;
      if (!valid(data)) return fault();
      const { status, contentType, body } = data;
      target.postMessage({ status, contentType, body });
      close();
    };
    try {
      control.postMessage(data, [port2]);
    } catch {
      port2.close();
      fault();
    }
  }
  addEventListener('pagehide', stop);
  host.onmessageerror = fault;
  try {
    if (self.origin !== 'null' || !self.SecurityPolicyViolationEvent) throw Error();
    url = URL.createObjectURL(new Blob([PRELUDE, event.data, HARNESS], { type: 'text/javascript' }));
    worker = new Worker(url);
    worker.onerror = event => { event.preventDefault(); fault(); };
    worker.onmessageerror = fault;
    const channel = new MessageChannel();
    control = channel.port1;
    control.onmessageerror = fault;
    control.onmessage = ({ data }) => {
      revoke();
      if (data !== 'ready') return fault();
      control.onmessage = fault;
      host.onmessage = forward;
      host.postMessage('ready');
    };
    worker.postMessage(null, [channel.port2]);
  } catch {
    fault();
  }
}
addEventListener('message', boot);
`;

function frameDocument() {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24))));
  return `<!doctype html><meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'; script-src 'nonce-${nonce}'; worker-src blob:">
    <script nonce="${nonce}">'use strict';
    const PRELUDE = ${JSON.stringify(PRELUDE)}, HARNESS = ${JSON.stringify(HARNESS)};
    ${BROKER}
    </script>`;
}

function bounded(text: unknown, limit: number): text is string {
  return typeof text === 'string' && text.length <= limit && new TextEncoder().encode(text).length <= limit;
}

function validPath(path: string) {
  if (typeof path !== 'string' || path.length > 4096 || !path.startsWith('/') || path.startsWith('//')) return false;
  if (/[#\\\p{Cc}]/u.test(path)) return false;
  const url = new URL(path, 'https://app.invalid');
  return url.origin === 'https://app.invalid' && !url.pathname.startsWith('//');
}

function media(value: unknown) {
  return value === 'application/json' || value === 'text/plain';
}

function requestData({ method, path, body, contentType }: WorkerFetchRequest) {
  if (!validPath(path) || !bounded(body, 65536) || !media(contentType)) throw new TypeError('Invalid worker request');
  if (method !== 'POST' && (method !== 'GET' || body !== '')) throw new TypeError('Invalid worker method or body');
  return { method, path, body, contentType };
}

function validStatus(status: number, body: string) {
  if (!Number.isInteger(status) || status < 200 || status > 599) return false;
  if (status >= 300 && status < 400) return false;
  return body === '' || (status !== 204 && status !== 205);
}

function replyData(data: unknown): Reply | undefined {
  if (!data || typeof data !== 'object') return;
  const { status, contentType, body } = data as Reply;
  if (!bounded(body, 65536) || !media(contentType) || !validStatus(status, body)) return;
  return { status, contentType, body };
}

function validTimer(ms: number) {
  return Number.isFinite(ms) && ms > 0 && ms <= 60_000;
}

type Cancel = (error: Error) => void;
interface Transport {
  port: MessagePort;
  pending: Set<Cancel>;
  requestMs: number;
  fail: () => void;
  timeout: () => void;
}

function send(transport: Transport, data: WorkerFetchRequest, signal?: AbortSignal): Promise<Reply> {
  const { pending, port, requestMs, fail } = transport;
  return new Promise((resolve, reject) => {
    const { port1, port2 } = new MessageChannel();
    const timer = setTimeout(transport.timeout, requestMs);
    function close() {
      pending.delete(cancel);
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      port1.onmessage = port1.onmessageerror = null;
      port1.close();
    }
    function cancel(error: Error) {
      close();
      reject(error);
    }
    function abort() {
      port1.postMessage('abort');
      cancel(signal!.reason);
    }
    pending.add(cancel);
    signal?.addEventListener('abort', abort, { once: true });
    port1.onmessageerror = fail;
    port1.onmessage = event => {
      if (!pending.has(cancel)) return;
      const reply = replyData(event.data);
      if (!reply) return fail();
      close();
      resolve(reply);
    };
    try {
      port.postMessage(data, [port2]);
    } catch {
      port2.close();
      fail();
    }
  });
}

function connect(frame: HTMLIFrameElement, input: Boot, signal?: AbortSignal): Promise<BrowserFetchWorker> {
  return new Promise((resolve, reject) => {
    const { port1, port2 } = new MessageChannel();
    const pending = new Set<Cancel>();
    let phase: 'boot' | 'ready' | 'closed' = 'boot';
    const timer = setTimeout(fail, input.bootMs);
    function endBoot() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      frame.removeEventListener('load', load);
    }
    function stop(error: Error) {
      if (phase === 'closed') return;
      phase = 'closed';
      endBoot();
      for (const cancel of pending) cancel(error);
      port1.onmessage = port1.onmessageerror = null;
      port1.postMessage('dispose');
      port1.close();
      port2.close();
      frame.removeEventListener('error', fail);
      frame.remove();
      reject(error);
    }
    function fail() { stop(new Error('Browser worker failed')); }
    function abort() { stop(signal!.reason); }
    function load() {
      try {
        if (!frame.contentWindow) return fail();
        // This is the only cross-window message. The sandboxed target has an opaque origin.
        frame.contentWindow.postMessage(input.source, '*', [port2]);
      } catch {
        fail();
      }
    }
    const transport = {
      port: port1, pending, requestMs: input.requestMs, fail,
      timeout: () => stop(new Error('Browser worker request timed out')),
    };
    const instance: BrowserFetchWorker = {
      async request(raw, options = {}) {
        options.signal?.throwIfAborted();
        if (phase !== 'ready') throw new Error('Browser worker closed');
        if (pending.size >= 16) throw new RangeError('Too many pending worker calls');
        return send(transport, requestData(raw), options.signal);
      },
      dispose() { stop(new Error('Browser worker disposed')); },
    };
    port1.onmessageerror = fail;
    port1.onmessage = event => {
      if (phase !== 'boot' || event.data !== 'ready') return fail();
      endBoot();
      phase = 'ready';
      resolve(instance);
    };
    signal?.addEventListener('abort', abort, { once: true });
    frame.addEventListener('load', load, { once: true });
    frame.addEventListener('error', fail);
    try {
      input.document.body.appendChild(frame);
    } catch {
      fail();
    }
  });
}

/** @experimental One sandboxed frame per classic IIFE defining app.default.fetch. */
export async function startBrowserFetchWorker(
  { document, source, title, bootMs, requestMs }: Boot, { signal }: Options = {},
): Promise<BrowserFetchWorker> {
  signal?.throwIfAborted();
  if (!validTimer(bootMs) || !validTimer(requestMs)) throw new RangeError('Invalid browser worker timeout');
  if (!bounded(source, 1024 * 1024)) throw new RangeError('Invalid browser worker source');
  const frame = document.createElement('iframe');
  if (!frame.sandbox?.supports('allow-scripts')) throw new Error('Unsupported browser sandbox');
  frame.sandbox.add('allow-scripts');
  frame.hidden = true;
  frame.title = title;
  frame.referrerPolicy = 'no-referrer';
  frame.srcdoc = frameDocument();
  return connect(frame, { document, source, title, bootMs, requestMs }, signal);
}
