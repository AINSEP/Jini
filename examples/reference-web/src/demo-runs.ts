import { driveA2uiDemoRun } from './a2ui-demo-run.js';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { parseRendererToAgentMessage, type RendererToAgentMessage } from '@jini-ai/protocol/a2ui';
import type { RunAgentPayload } from '@jini-ai/protocol';
import type { createLocalNodeDaemon } from '@jini-ai/server';

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

export async function runDemo(
  runId: string,
  prompt: string,
  project: string,
  lifecycle: Parameters<NonNullable<Parameters<typeof createLocalNodeDaemon>[0]['onRunStarted']>>[0]['lifecycle'],
): Promise<void> {
  let canceled = false;
  lifecycle.onCancelRequested({ runId, listener: () => {
    canceled = true;
  } });

  const emitAgent = (data: RunAgentPayload) => lifecycle.emit({ runId, input: { event: 'agent', data } });
  const stopIfCanceled = async (): Promise<boolean> => {
    if (!canceled) return false;
    await lifecycle.finish({ runId, status: 'cancelled', code: null, signal: null, resumable: false });
    return true;
  };

  await emitAgent({ type: 'status', label: 'Inspecting workspace', detail: `examples/sample-projects/${project}` });
  await delay(260);
  if (await stopIfCanceled()) return;

  await emitAgent({ type: 'tool_use', id: `${runId}-inspect`, name: 'workspace.inspect', input: { project } });
  await delay(320);
  if (await stopIfCanceled()) return;

  const inspectedFiles =
    project === 'starter-site'
      ? ['index.html', 'styles.css', 'app.js', 'README.md']
      : ['src/cart.js', 'test/cart.test.js', 'README.md'];
  await emitAgent({
    type: 'tool_result',
    toolUseId: `${runId}-inspect`,
    content: `Found ${inspectedFiles.length} files: ${inspectedFiles.join(', ')}`,
    isError: false,
  });

  const response = [
    `I inspected **${project}** through the Jini daemon and received your request:\n\n> ${prompt.trim()}\n\n`,
    project === 'bug-hunt'
      ? 'The sample has an intentional cart-total defect and a focused Node test that exposes it. A good first live-agent task is: **“run the tests, explain the failure, and fix only the bug.”**'
      : 'This is a zero-dependency browser project. A good first live-agent task is: **“add a filter for completed items while preserving the existing visual style.”**',
    '\n\nThis response used a durable run, replayable SSE events, and the shared `@jini-ai/chat/react` renderer.',
  ];

  for (const chunk of response) {
    await delay(220);
    if (await stopIfCanceled()) return;
    await emitAgent({ type: 'text_delta', delta: chunk });
  }
  await emitAgent({ type: 'usage', usage: { input_tokens: 34, output_tokens: 118 }, durationMs: 1_230 });
  await lifecycle.finish({ runId, status: 'succeeded', code: 0, signal: null, resumable: false });
}

// ---------------------------------------------------------------------------------------------
// A2UI Lab demo: a real agent-driven surface (createSurface -> updateComponents -> updateDataModel)
// streamed through the same RunLifecycle every other playground demo uses, plus a real renderer ->
// agent `action` round trip when the fixture's button is clicked. See `A2uiLab.tsx` for the
// browser-side interpreter/renderer this drives, and `3f2370766^:packages/a2ui/source-map.md` for
// what this port of the spec does and does not implement.
// ---------------------------------------------------------------------------------------------

/**
 * One resolver queue per in-flight A2UI run, fed by `startA2uiActionRelay` below and drained by
 * `waitForA2uiAction`. A queue (not a single slot) so more than one click queued up faster than
 * the demo consumes them is never silently dropped — `deliverA2uiAction` always hands the message
 * to the *oldest* still-waiting call.
 */
const a2uiActionQueues = new Map<string, {
  waiters: Array<(message: RendererToAgentMessage) => void>;
  pending: RendererToAgentMessage[];
}>();

function registerA2uiActionWaiter(runId: string, resolve: (message: RendererToAgentMessage) => void): void {
  const queue = a2uiActionQueues.get(runId) ?? { waiters: [], pending: [] };
  a2uiActionQueues.set(runId, queue);
  const pending = queue.pending.shift();
  if (pending) resolve(pending);
  else queue.waiters.push(resolve);
}

/** @returns `true` if a waiting call actually received this message, `false` if nothing was waiting (e.g. a stray/late POST after the demo already finished). */
function deliverA2uiAction(runId: string, message: RendererToAgentMessage): boolean {
  const queue = a2uiActionQueues.get(runId);
  if (!queue) return false;
  // A live run also waits while it streams the previous click's two updates.
  const resolveNext = queue.waiters.shift();
  if (resolveNext) resolveNext(message);
  else queue.pending.push(message);
  return true;
}

function clearA2uiActionWaiters(runId: string): void {
  a2uiActionQueues.delete(runId);
}

/**
 * Waits for the next renderer -> agent action on `runId`, or `null` if `isCanceled` flips true
 * first. Polls the cancellation flag on a short interval rather than a proper cancelable-promise
 * primitive — a deliberate, documented simplification for a lab demo, not production run-control
 * code (`@jini-ai/daemon`'s own `RunLifecycle` has no "cancel a pending await" primitive to hook into
 * here; building one was out of scope for this task).
 */
function waitForA2uiAction(runId: string, isCanceled: () => boolean): Promise<RendererToAgentMessage | null> {
  return new Promise((settle) => {
    let done = false;
    const pollTimer = setInterval(() => {
      if (!done && isCanceled()) {
        done = true;
        clearInterval(pollTimer);
        settle(null);
      }
    }, 200);
    registerA2uiActionWaiter(runId, (message) => {
      if (done) return;
      done = true;
      clearInterval(pollTimer);
      settle(message);
    });
  });
}

export async function runA2uiDemo(
  runId: string,
  lifecycle: Parameters<NonNullable<Parameters<typeof createLocalNodeDaemon>[0]['onRunStarted']>>[0]['lifecycle'],
): Promise<void> {
  try {
    await driveA2uiDemoRun({ runId, lifecycle, ports: { delay, now: Date.now, waitForAction: waitForA2uiAction, clearActionWaiters: clearA2uiActionWaiters } });
  } finally {
    clearA2uiActionWaiters(runId);
  }
}

/**
 * A small, dedicated `POST /a2ui-action` relay for the A2UI Lab's browser -> daemon round trip —
 * deliberately its own `node:http` server on its own port, not a second route added to the
 * daemon's already-listening Express `Server`. Node's `http.Server` fires *every* registered
 * 'request' listener for *every* request (unlike a DOM event, there is no stopPropagation), so
 * adding a second listener to intercept just this one path would still leave Express's own
 * listener trying to handle (and 404, after this listener already wrote a response) the exact
 * same request — `ERR_HTTP_HEADERS_SENT` territory. A separate server sidesteps that entirely;
 * `vite.config.ts` proxies `/a2ui-action` to it so the browser still only ever talks to one origin.
 */
export function startA2uiActionRelay(port: number): HttpServer {
  const server = createHttpServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/a2ui-action') {
      res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'not found' }));
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      let body: { runId?: unknown; message?: unknown };
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { runId?: unknown; message?: unknown };
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'malformed JSON body' }));
        return;
      }
      if (typeof body.runId !== 'string' || body.runId.length === 0) {
        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'runId is required' }));
        return;
      }
      // Real spec-conformance enforcement, not a rubber stamp: an envelope that fails
      // `@jini-ai/agentic/a2ui`'s own renderer -> agent schema (missing version, malformed action shape, ...)
      // is refused here at the network boundary, before it can ever reach `runA2uiDemo`.
      const parsed = parseRendererToAgentMessage({ raw: body.message });
      if (!parsed.ok) {
        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: parsed.reason }));
        return;
      }
      const delivered = deliverA2uiAction(body.runId, parsed.message);
      if (!delivered) {
        res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'no A2UI run is currently waiting for an action on this runId' }));
        return;
      }
      res.writeHead(202, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true }));
    });
  });
  server.listen(port, '127.0.0.1');
  return server;
}
