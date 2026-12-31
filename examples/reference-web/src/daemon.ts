import { createAnthropicProxyRegistration } from '@jini-ai/provider-plugins/model-proxy-anthropic';
import { createAzureProxyRegistration } from '@jini-ai/provider-plugins/model-proxy-azure';
import { createGoogleProxyRegistration } from '@jini-ai/provider-plugins/model-proxy-google';
import { createOllamaProxyRegistration } from '@jini-ai/provider-plugins/model-proxy-ollama';
import { createOpenAiProxyRegistration } from '@jini-ai/provider-plugins/model-proxy-openai';
import { driveA2uiDemoRun } from './a2ui-demo-run.js';
import { existsSync, mkdirSync, writeSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, extname, join, resolve } from 'node:path';
import { parseRendererToAgentMessage, type RendererToAgentMessage } from '@jini-ai/protocol/a2ui';
import Database from 'better-sqlite3';
import { createAgentExecutor } from '@jini-ai/daemon';
import { createAtomicWriterPort, createFileLockPort } from '@jini-ai/node-adapters/fs';
import { backupOriginalOnce, withFileLock, writeFileAtomicAsync, writeJsonFileAtomicAsync } from '@jini-ai/platform/fs';
import { createProcessControlPort, nodeCommandShell, nodeSpawnPort } from '@jini-ai/node-adapters/process';
import { installProcessFatalHandlers, listProcessSnapshots, stopProcesses, waitForProcessExit } from '@jini-ai/platform/process';
import { createSystemClock } from '@jini-ai/platform/system';
import type { AgentExecutorRuntimePorts } from '@jini-ai/daemon/ports/runtime';
import { createAgentRuntimeBindings, createNativeAgentRuntime, runAnthropicToolTurn, runAzureToolTurn, runGoogleToolTurn, runOllamaToolTurn, runOpenAiToolTurn, validateBaseUrl } from '@jini-ai/agent-runtime';
import type { AgentRuntimePort } from '@jini-ai/daemon/ports/agent-runtime';
import type { ToolRegistration } from '@jini-ai/core';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createErrorCatalog } from '@jini-ai/core/errors/catalog';
import { mintToolErrorId } from '@jini-ai/core/errors/error-id';
import { createErrorReporter } from '@jini-ai/core/errors/reporter';
import { attachmentCleanupRoutes, attachmentUploadRoutes, createDiskAttachmentStore, createFrontendControl, mediaRoutes, memoryRoutes } from '@jini-ai/daemon/http';
import { createBuiltinVendorAdapterRegistry, createMediaDispatchEngine, createSqliteMediaTaskStore } from '@jini-ai/integrations/media-providers';
import { createNodeMediaHttpClient, nodeMediaGuardedFetch } from '@jini-ai/integrations/media-providers/node';
import { createExtractionLog, createNoteStore, createVerifyLog } from '@jini-ai/memory';
import { createLocalNodeDaemon, installGracefulShutdown, mountRoutes, nodeSessionTimer } from '@jini-ai/server';
import { createApprovalCards } from '@jini-ai/server/approval-cards';
import { createPlaygroundSignIn, PLAYGROUND_OWNER, PLAYGROUND_SIGN_IN_PATH } from './approval-sign-in.js';
import { CHAT_CAPABILITIES } from '@jini-ai/chat/core';
import { PAGE_CAPABILITIES } from '@jini-ai/agentic';
import type { RunAgentPayload } from '@jini-ai/protocol';
import type { OAuthCallbackListener } from '@jini-ai/provider-plugins/xai/oauth-port';
import { xaiRoutes } from '@jini-ai/provider-plugins/xai/routes';
import { hostOAuthPort } from './xai-oauth-port.js';
import { WEBMCP_LAB_CAPABILITIES } from './webmcp-lab-capabilities.js';
import {
  createPlaygroundRuntimeEnvironment,
  decodePlaygroundRunRequest,
  failPlaygroundRunBeforeExecutor,
  promptWithPlaygroundAttachments,
  playgroundAttachmentLaunchOptions,
} from './playground-request.js';
import {
  createPlaygroundWorkingDirectoryAuthority,
  isLoopbackAddress,
} from './working-directory-authority.js';
import { resolveJiniMcpBridge, type JiniMcpBridgeInjection } from './mcp-bridge.js';

/** Platform's process functions behind core's port; node-adapters takes them injected (it imports no other package's implementation). */
const nodeProcessControl = createProcessControlPort({ functions: { listProcessSnapshots, stopProcesses, waitForProcessExit } });
/** Platform's lock and atomic-writer functions under core's port names (node-adapters takes them injected too). */
const nodeFileLock = createFileLockPort({ withFileLock });
const nodeAtomicWriter = createAtomicWriterPort({ writeFileAtomicAsync, writeJsonFileAtomicAsync, backupOriginalOnce });

/** The Node implementations of the OS-facing ports the agent executor needs, bound from the env this host owns. */
function executorRuntimeFor({ hostEnv }: { hostEnv: NodeJS.ProcessEnv }, _optional: Record<string, never> = {}): AgentExecutorRuntimePorts {
  return { spawn: nodeSpawnPort, processes: nodeProcessControl, fileLock: nodeFileLock, writer: nodeAtomicWriter, commandShell: nodeCommandShell({ env: hostEnv }) };
}

const PLAYGROUND_PREFIX = 'playground:';

/**
 * Ports, overridable so a second playground can run beside an already-running one — which is what
 * verifying a change against a live browser needs when someone else's instance already holds the
 * defaults. Defaults are unchanged, so `pnpm daemon` behaves exactly as before.
 *
 * `JINI_PLAYGROUND_WEB_PORT` must match the port Vite is actually serving on, because it is what
 * `JINI_ALLOWED_ORIGINS` below is built from, and that is what lets the daemon's same-origin guard
 * accept a browser sitting on the dev server's origin rather than the daemon's own.
 */
function portFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) {
    throw new Error(`${name} must be an integer port between 1 and 65535 (received ${JSON.stringify(raw)})`);
  }
  return parsed;
}

const PLAYGROUND_PORT = portFromEnv('JINI_PLAYGROUND_PORT', 4317);
const PLAYGROUND_WEB_PORT = portFromEnv('JINI_PLAYGROUND_WEB_PORT', 4173);
/**
 * The A2UI Lab action relay's own port — deliberately a second, dedicated `node:http` server, not
 * a route bolted onto the daemon's own Express app. See `startA2uiActionRelay`'s doc for why.
 */
const A2UI_ACTION_PORT = portFromEnv('JINI_PLAYGROUND_A2UI_ACTION_PORT', 4318);
const A2UI_DEMO_AGENT_ID = 'a2ui-demo';
const PROJECTS = new Set(['starter-site', 'bug-hunt']);
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const dataDir = resolve(repoRoot, '.jini/playground');
const uploadDir = resolve(dataDir, 'uploads');

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

const MCPUI_LAB_RESOURCE_URI = 'ui://mcpui-lab/counter-widget';
const MCPUI_LAB_RESOURCE_MIME_TYPE = 'text/html;profile=mcp-app';
const MCPUI_LAB_VIEW_ROUTE = '/mcpui-lab/view';
/**
 * Built by `vite build --config vite.mcpui-view.config.ts` (`pnpm build`/`pnpm build:mcpui-view`)
 * from `mcpui-view-src/mcp-app.ts` — the real `@modelcontextprotocol/ext-apps` `App` SDK, not a
 * hand-rolled reimplementation (see that file's module doc). `vite-plugin-singlefile` inlines the
 * View's JS/CSS into one HTML document; the path below is where that plugin actually places it
 * (it preserves the entry's relative path under `outDir`, verified against a real build rather
 * than assumed).
 */
const MCPUI_LAB_VIEW_BUILD_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../dist-mcpui-view/mcpui-view-src/mcp-app.html',
);
/** No-store: this is a live fixture edited during the stress-test session, not a cacheable asset. */
const MCPUI_LAB_VIEW_CSP =
  "default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'";

/**
 * `show_mcpui_widget` — a real Jini-registered tool, automatically seeded into the searchable
 * tool catalog `createLocalNodeDaemon` builds from every `toolRegistrations` entry (see
 * `packages/node-host/src/create-local-node-daemon.ts`'s `reseedToolCatalog` call), so a spawned
 * CLI agent can find it via `search_tools`/`describe_tool` and invoke it via
 * `execute_delegated_tool` — the exact same `ToolExecutor`-gated path `AgentLab`'s page.* verbs
 * already prove end-to-end, no new authorization mechanism.
 *
 * Its result carries a `ui://` resource id (the MCP Apps naming convention — see
 * `apps.mdx`'s "UI Resource Format") that `McpUiLabHost.tsx`'s `registerToolRenderer` card
 * resolves directly to this daemon's own `/mcpui-lab/view` endpoint, rather than through a real
 * `resources/read` round-trip against an MCP server. That is this fixture's one deliberate
 * simplification of the spec: the handshake, the message envelope, and the teardown
 * request/response are all real; server-side resource discovery/resolution is not reimplemented.
 */
const showMcpUiWidgetTool: ToolRegistration = {
  descriptor: {
    id: 'show_mcpui_widget',
    description:
      'Open an interactive MCP Apps demo widget (a small counter) for the user, rendered in a real '
      + 'sandboxed cross-origin iframe using the MCP-UI/MCP-Apps JSON-RPC handshake (ui/initialize, '
      + 'ui/notifications/initialized, ui/resource-teardown). Use this when the user asks to see, open, '
      + 'show, launch, or demo the MCP UI / MCP Apps widget, panel, or sandboxed iframe.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Optional display title for the widget panel.' },
      },
      additionalProperties: false,
    },
  },
  policy: { authorize: () => 'allow' },
  handler: async (ctx) => {
    const input = (ctx.input ?? {}) as { title?: unknown };
    const title =
      typeof input.title === 'string' && input.title.trim().length > 0 ? input.title.trim() : 'MCP Apps demo widget';
    return {
      uri: MCPUI_LAB_RESOURCE_URI,
      mimeType: MCPUI_LAB_RESOURCE_MIME_TYPE,
      title,
    };
  },
};

async function runDemo(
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

/**
 * Resolves the `jini-mcp` bridge injected into MCP-capable agent runs, reporting a missing build
 * as a startup warning rather than a boot failure: the demo agent and every non-MCP runtime run
 * fine without it, so refusing to start would break more than it protects.
 */
function resolvePlaygroundMcpBridge(): JiniMcpBridgeInjection | undefined {
  const resolution = resolveJiniMcpBridge({
    repoRoot,
    daemonUrl: `http://127.0.0.1:${PLAYGROUND_PORT}`,
    nodePath: process.execPath,
    fileExists: existsSync,
    join,
  });
  if (!resolution.ok) {
    console.warn(
      `[Jini Playground] @jini-ai/mcp is not built (${resolution.missingPath} is missing), so agent runs `
        + 'start without the jini MCP bridge and no agent can call execute_delegated_tool. '
        + 'Run `pnpm --filter @jini-ai/mcp build`.',
    );
    return undefined;
  }
  return resolution.injection;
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

async function runA2uiDemo(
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
function startA2uiActionRelay(port: number): HttpServer {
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

async function main(): Promise<void> {
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(uploadDir, { recursive: true });
  // Writes a merged `.mcp.json` into each run's cwd at spawn — for a granted working directory
  // that is the user's own folder, which is exactly why the grant is an explicit, secret-gated act.
  const mcpBridge = resolvePlaygroundMcpBridge();
  process.env.JINI_DISABLE_API_AUTH = '1';
  process.env.JINI_ALLOWED_ORIGINS =
    `http://127.0.0.1:${PLAYGROUND_WEB_PORT},http://localhost:${PLAYGROUND_WEB_PORT}`;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
  };
  const runtime = createNativeAgentRuntime({ env }, { appDataDir: dataDir });
  const agentRuntime = createAgentRuntimeBindings({ runtime }) satisfies AgentRuntimePort;
  const runtimeExecutorOptions = { runtimeState: runtime.state, hostEnv: runtime.hostEnv,
    codexDisablePlugins: runtime.codex.disablePlugins === true, piGracefulShutdownMs: runtime.pi.gracefulShutdownMs ?? 5000 };
  const mediaTaskStore = await createSqliteMediaTaskStore({ dbPath: resolve(dataDir, 'media-tasks.db') });
  const memoryRoutesDeps = {
    notes: createNoteStore({ validTypes: ['note'], defaultType: 'note' }, { fileLock: { withFileLock } }),
    extractions: createExtractionLog({}),
    verifications: createVerifyLog({}),
    dataDir,
  };
  const workingDirectoryAuthority = await createPlaygroundWorkingDirectoryAuthority({
    repoRoot,
    projects: PROJECTS,
    grantSecret: process.env.JINI_PLAYGROUND_GRANT_SECRET,
  });
  // Composer file/image uploads from `@jini-ai/daemon/http`: this store plus
  // `registerAttachmentRoutes` below plus the `claim`/`cleanupRun` calls in `onRunStarted` are the
  // whole integration. Every quota here is the package default; they are named rather than omitted
  // only because a playground is where someone reads them.
  const attachmentStore = await createDiskAttachmentStore({
    uploadDirectory: uploadDir,
  });
  const attachmentPruneTimer = setInterval(() => {
    void attachmentStore.pruneExpired({}).catch((error: unknown) => {
      console.error('[Jini Playground] attachment retention cleanup failed', error);
    });
  }, 5 * 60 * 1_000);
  attachmentPruneTimer.unref();

  /**
   * Agent-driven frontend control. The playground allows every capability outright because it is a
   * demo on loopback; a real product supplies a policy that consults its own roles.
   */
  const frontendControl = createFrontendControl({
    setTimer: nodeSessionTimer,
    // The lab binds a DOM driver without a host file resolver.
    // Only the native renderer's session claims page.screenshot. The daemon catalog is unscoped.
    capabilities: [...PAGE_CAPABILITIES.filter(({ id }) => id !== 'page.upload_file'), ...CHAT_CAPABILITIES, ...WEBMCP_LAB_CAPABILITIES],
    resolveBindToken: ({ request }) => {
      try {
        return decodePlaygroundRunRequest({
          contextRef: request.contextRef,
          allowedProjects: PROJECTS,
          prefix: PLAYGROUND_PREFIX,
        }).frontendBindToken;
      } catch {
        // A run whose context this host cannot read is not this seam's problem to report — the
        // run-start path already fails it with a real message.
        return undefined;
      }
    },
  }, { policy: { authorize: () => 'allow' } });

  // Owned here so `onShutdown` stops the same loopback listener the xAI routes opened: the fixed
  // 127.0.0.1:56121 socket would otherwise outlive the daemon by up to its 30-minute self-close timeout.
  const xaiListenerRef: { current: OAuthCallbackListener | null } = { current: null };
  // Deleting and paying ask first, and only a signed-in browser can say yes.
  const signIn = createPlaygroundSignIn();
  let daemon: Awaited<ReturnType<typeof createLocalNodeDaemon>>;
  try {
    daemon = await createLocalNodeDaemon({
      agentExecutor: runtimeExecutorOptions,
      approvalCards: createApprovalCards({ personForRun: () => PLAYGROUND_OWNER, resolvePerson: signIn.resolvePerson }),
      // Provider tool turns and the base-URL guard are host-bound: the server preset ships no implementation.
      toolTurns: { anthropic: runAnthropicToolTurn, openai: runOpenAiToolTurn, azure: runAzureToolTurn, google: runGoogleToolTurn, ollama: runOllamaToolTurn },
      // The proxy serves exactly these providers: the host picks the vendors, the daemon and server list none.
      proxyProviders: [createAnthropicProxyRegistration(), createOpenAiProxyRegistration(), createAzureProxyRegistration(), createGoogleProxyRegistration(), createOllamaProxyRegistration()],
      baseUrlGuard: { validate: validateBaseUrl },
      // Process control, file lock and atomic writer are host-bound too: the preset imports no platform implementation.
      osPorts: { spawn: nodeSpawnPort, processes: nodeProcessControl, fileLock: nodeFileLock, writer: nodeAtomicWriter, commandShell: nodeCommandShell, clock: createSystemClock() },
      dataDir,
      // The host supplies the SQLite driver; Jini never autoloads it.
      open: (file, options) => new Database(file, options),
      port: PLAYGROUND_PORT,
      packs: [],
      env,
      resolveWorkspaceRoot: ({ request: { resourceRef } }) =>
        PROJECTS.has(resourceRef) ? resolve(repoRoot, 'examples/sample-projects', resourceRef) : undefined,
      toolRegistrations: [...frontendControl.toolRegistrations, showMcpUiWidgetTool],
      httpExtensions: [
        (app) => {
          app.get(PLAYGROUND_SIGN_IN_PATH, (request, response) => {
            const cookie = signIn.cookieFor(request.query['token']);
            if (cookie === undefined) {
              response.status(403).json({ message: 'Sign-in refused' });
              return;
            }
            response.setHeader('Set-Cookie', cookie);
            response.redirect(303, '/');
          });
        },
        (app, context) => mountRoutes({ app, routes: frontendControl.routes({ host: context.routeHost }) }),
        (app) => {
          // Served from THIS daemon's own origin — a genuinely different port than the Vite dev
          // server hosting `McpUiLab.tsx` — because the MCP Apps spec requires the View to be a
          // different origin from the Host, and that's what makes
          // `sandbox="allow-scripts allow-same-origin"` safe to use on the embedding iframe
          // Deliberately NOT added to `vite.config.ts`'s `/api` proxy —
          // proxying it would put it on the Vite origin instead, defeating the whole point.
          app.get(MCPUI_LAB_VIEW_ROUTE, (_request, response) => {
            // Read fresh per-request (not cached at startup) so rebuilding the View during a
            // live session — `pnpm build:mcpui-view` — shows up on the next iframe load without
            // restarting the daemon, matching `vite.config.ts`'s starter-preview precedent.
            readFile(MCPUI_LAB_VIEW_BUILD_PATH, 'utf8')
              .then((html) => {
                response.status(200);
                response.setHeader('Content-Type', 'text/html; charset=utf-8');
                response.setHeader('Content-Security-Policy', MCPUI_LAB_VIEW_CSP);
                response.setHeader('X-Content-Type-Options', 'nosniff');
                response.setHeader('Cache-Control', 'no-store');
                response.end(html);
              })
              .catch(() => {
                response.status(503).json({
                  message:
                    `${MCPUI_LAB_VIEW_BUILD_PATH} is missing — run `
                    + '`pnpm --filter @jini-app/reference-web run build:mcpui-view` to build the MCP Apps View.',
                });
              });
          });
        },
        (app) => {
          app.post('/api/playground/working-directory-grants', async (request, response) => {
            if (!isLoopbackAddress(request.socket.remoteAddress)) {
              response.status(403).json({ message: 'Working-directory grant denied' });
              return;
            }
            try {
              const body = request.body as { directory?: unknown } | undefined;
              const directory = await workingDirectoryAuthority.grant(
                body?.directory,
                request.get('x-jini-grant-secret'),
              );
              response.status(201).json({ directory });
            } catch {
              response.status(403).json({ message: 'Working-directory grant denied' });
            }
          });
        },
        // `POST`/`DELETE /api/attachments`, replacing ~70 lines of hand-rolled upload plumbing this
        // file used to carry. The same-origin guard is on by default and works here because
        // `JINI_ALLOWED_ORIGINS` above already names the Vite dev origin the browser sends.
        // The upload reads the raw request bytes, so its list is mounted without the parsed body (`rawBody`); the cleanup reads JSON.
        (app, { routeHost }) => {
          const deps = { store: attachmentStore, resolveOwnerId: () => PLAYGROUND_OWNER.id };
          mountRoutes({ app, routes: attachmentUploadRoutes({ deps, host: routeHost }) }, { rawBody: true });
          mountRoutes({ app, routes: attachmentCleanupRoutes({ deps, host: routeHost }) });
          // Return only references already held by the composer, never a list of other drafts.
          app.post('/api/playground/pending-attachments', async (request, response) => {
            const refs: unknown = request.body?.refs;
            if (!Array.isArray(refs)) {
              response.status(400).json({ message: 'Expected attachment references' });
              return;
            }
            const pending = await attachmentStore.listPendingForOwner({ ownerId: PLAYGROUND_OWNER.id });
            const available = new Set(pending.map(item => item.ref));
            response.json(refs.filter(ref => available.has(ref)));
          });
        },
        (app, { routeHost }) =>
          mountRoutes({ app, routes: xaiRoutes({ deps: { oauth: hostOAuthPort, baseUrlGuard: { validate: validateBaseUrl }, now: () => Date.now(), dataDir, listenerRef: xaiListenerRef }, host: routeHost }) }),
        (app, { routeHost }) => mountRoutes({ app, routes: memoryRoutes({ deps: memoryRoutesDeps, host: routeHost }) }),
        (app, { routeHost }) =>
          mountRoutes({ app, routes: mediaRoutes({ deps: {
              engine: createMediaDispatchEngine({
                registry: createBuiltinVendorAdapterRegistry(),
                httpClient: createNodeMediaHttpClient({}),
                guardedFetch: nodeMediaGuardedFetch,
              }, { credentials: {} }),
              // The daemon's route port takes object args; the integrations store is positional.
              taskStore: {
                create: ({ input }) => mediaTaskStore.create(input),
                get: ({ id }) => mediaTaskStore.get(id),
                update: ({ id, patch }) => mediaTaskStore.update(id, patch),
                listByOwner: ({ ownerRef }, options) => mediaTaskStore.listByOwner(ownerRef, options),
                delete: ({ id }) => mediaTaskStore.delete(id),
              },
            }, host: routeHost }) }),
      ],
      onShutdown: async () => {
        const xaiListener = xaiListenerRef.current;
        xaiListenerRef.current = null;
        // Best-effort — the listener self-closes on its own timeout anyway.
        if (xaiListener) await xaiListener.stop();
        clearInterval(attachmentPruneTimer);
        await attachmentStore.dispose();
        await mediaTaskStore.close();
        await runtime.dispose({});
      },
      onRunStarted: (context) => {
        // Bind first: the run must be reachable from its own tab before the agent starts asking.
        frontendControl.bindOnStarted(context);
        const { request, run, lifecycle } = context;
        // Checked before decodePlaygroundRunRequest: the A2UI Lab's contextRef is not shaped like a
        // playground sample-project request (no prompt/project — it is a standalone UI demo, not a
        // workspace inspection), so it must never reach that playground-specific decoder.
        if (request.agentId === A2UI_DEMO_AGENT_ID) {
          void runA2uiDemo(run.id, lifecycle).catch((error: unknown) => {
            console.error('[A2UI Lab] demo run failed', error);
          });
          return;
        }
        void (async () => {
          try {
            const decoded = decodePlaygroundRunRequest({
              contextRef: request.contextRef,
              allowedProjects: PROJECTS,
              prefix: PLAYGROUND_PREFIX,
            });
            const claimed = await attachmentStore.claim({
              attachments: decoded.attachments ?? [],
              runId: run.id,
            });
            const {
              attachments: _untrustedAttachments,
              ...decodedWithoutAttachments
            } = decoded;
            const trustedRequest = {
              ...decodedWithoutAttachments,
              ...(claimed.attachments.length > 0
                ? { attachments: claimed.attachments }
                : {}),
            };
            if (request.agentId === undefined || request.agentId === 'playground-demo') {
              await runDemo(
                run.id,
                promptWithPlaygroundAttachments(trustedRequest),
                decoded.project,
                lifecycle,
              );
              return;
            }

            const cwd = await workingDirectoryAuthority.resolveForRun(
              decoded.workingDirectory,
              decoded.project,
            );
            const executor = createAgentExecutor({ lifecycle, hostEnv: runtimeExecutorOptions.hostEnv, runtime: executorRuntimeFor({ hostEnv: runtimeExecutorOptions.hostEnv }),
              agentRuntime }, {
              // Gives the spawned CLI `execute_delegated_tool`, the agent-native route into the
              // same `ToolExecutor` gate `frontendControl` registers its capabilities behind.
              ...(mcpBridge !== undefined ? { mcpJsonInjection: mcpBridge } : {}),
              // The preset's cards, so this host's own executor shows them too.
              ...daemon.approvalPorts,
            });
            await executor.run({
              runId: run.id,
              agentId: request.agentId,
              prompt: promptWithPlaygroundAttachments(trustedRequest),
              cwd,
            }, {
              env: createPlaygroundRuntimeEnvironment(process.env),
              ...(decoded.model !== undefined ? { model: decoded.model } : {}),
              ...(decoded.reasoning !== undefined ? { reasoning: decoded.reasoning } : {}),
              ...playgroundAttachmentLaunchOptions({ attachments: claimed.attachments, batchDirectory: claimed.batchDirectory }),
            });
            await lifecycle.waitForTerminal({ runId: run.id });
          } catch (error: unknown) {
            console.error(`[Jini Playground] ${request.agentId} run failed`, error);
            await failPlaygroundRunBeforeExecutor({
              lifecycle,
              runId: run.id,
            });
          } finally {
            await attachmentStore.cleanupRun({ runId: run.id });
          }
        })();
      },
    });
  } catch (error) {
    clearInterval(attachmentPruneTimer);
    await attachmentStore.dispose();
    await mediaTaskStore.close();
    throw error;
  }

  const a2uiActionRelay = startA2uiActionRelay(A2UI_ACTION_PORT);

  console.log(`[Jini Playground] daemon ready at ${daemon.url}`);
  console.log(`[Jini Playground] sign in to answer approval cards: http://127.0.0.1:${PLAYGROUND_WEB_PORT}${signIn.path}`);
  console.log(`[A2UI Lab] action relay ready at http://127.0.0.1:${A2UI_ACTION_PORT}`);
  // `@jini-ai/server`'s installGracefulShutdown, not a hand-rolled SIGINT/SIGTERM pair: same
  // idempotent-on-a-second-signal behavior this file used to implement itself, plus a 10s
  // forced-exit fallback (matching Docker's own SIGTERM grace period) if `daemon.stop()` ever
  // wedges — the old flag-guarded `stop` had no such fallback and could hang the process forever
  // on a stuck teardown.
  installGracefulShutdown({ stop: async () => {
    a2uiActionRelay.close();
    await daemon.stop();
  } });
}

function writeIncident({ message }: { message: string }): void {
  writeSync(process.stderr.fd, `Jini Playground daemon: ${message}\n`);
}

const reporter = createErrorReporter({
  logger: { error: writeIncident, warn: writeIncident },
  ids: { newId: () => mintToolErrorId({ randomHex: ({ bytes }) => randomBytes(bytes).toString('hex') }) },
  clock: createSystemClock(),
  catalog: createErrorCatalog({ sentences: [], scopes: [] }),
  versions: { app: 'unknown', jini: 'unknown' },
  observability: createNoopObservabilityPort({}),
});
const boundary = installProcessFatalHandlers({ events: process, exit: ({ code }) => process.exit(code) }, {
  onFatal: fault => reporter.record({ ...fault, operation: 'process.fatal' }),
});
main().catch((error: unknown) => boundary.fatal({ error, step: 'Start the reference daemon' }));
