/**
 * @module minimal-host entry point
 *
 * The neutrality-proof entry point (README.md; ADS-memory/reports/jini-port/extraction-plan.md §2.4/§7):
 * uses `@jini-ai/*` engine packages with a host-owned SQLite driver, boots a real `createLocalNodeDaemon` daemon (the "host
 * preset" — zero product concepts, zero interfaces implemented) with no feature packs, then
 * exercises its complete run vertical slice over real HTTP: create, stream, reconnect with a
 * cursor, cancel, restart and replay. `scripts/health-boot.ts` runs this file from a scratch copy
 * of this package installed from packed `@jini-ai/*` tarballs (never a workspace link) as the actual
 * proof that the engine works outside this monorepo's source tree.
 */
import { createAnthropicProxyRegistration } from '@jini-ai/provider-plugins/model-proxy-anthropic';
import { createAzureProxyRegistration } from '@jini-ai/provider-plugins/model-proxy-azure';
import { createGoogleProxyRegistration } from '@jini-ai/provider-plugins/model-proxy-google';
import { createOllamaProxyRegistration } from '@jini-ai/provider-plugins/model-proxy-ollama';
import { createOpenAiProxyRegistration } from '@jini-ai/provider-plugins/model-proxy-openai';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
// health-boot runs this file with plain `node`, whose type stripping never maps .js to .ts.
import { acpFixtureDef } from './acp-fixture.ts';
import { runToolBoundaryCanary } from './tool-boundary.ts';
import { createAgentExecutor } from '@jini-ai/daemon';
import { createAgentRuntimeBindings, createNativeAgentRuntime, runAnthropicToolTurn, runAzureToolTurn, runGoogleToolTurn, runOllamaToolTurn, runOpenAiToolTurn, validateBaseUrl } from '@jini-ai/agent-runtime';
import { type AgentLaunchResolution } from '@jini-ai/core/contracts/agents';
import { fetchWithTimeout } from '@jini-ai/platform';
import { FETCH_TIMEOUT_MS } from '@jini-ai/core/net';
import { createLocalNodeDaemon } from '@jini-ai/server';
import { createAtomicWriterPort, createFileLockPort } from '@jini-ai/node-adapters/fs';
import { backupOriginalOnce, withFileLock, writeFileAtomicAsync, writeJsonFileAtomicAsync } from '@jini-ai/platform/fs';
import { createProcessControlPort, nodeCommandShell, nodeSpawnPort } from '@jini-ai/node-adapters/process';
import { listProcessSnapshots, stopProcesses, waitForProcessExit } from '@jini-ai/platform/process';
import { createSystemClock } from '@jini-ai/platform/system';
import type { AgentExecutorRuntimePorts } from '@jini-ai/daemon/ports/runtime';
import type { AgentRuntimePort } from '@jini-ai/daemon/ports/agent-runtime';

/** Platform's process functions behind core's port; node-adapters takes them injected (it imports no other package's implementation). */
const nodeProcessControl = createProcessControlPort({ functions: { listProcessSnapshots, stopProcesses, waitForProcessExit } });
/** Platform's lock and atomic-writer functions under core's port names (node-adapters takes them injected too). */
const nodeFileLock = createFileLockPort({ withFileLock });
const nodeAtomicWriter = createAtomicWriterPort({ writeFileAtomicAsync, writeJsonFileAtomicAsync, backupOriginalOnce });

/** The Node implementations of the OS-facing ports the agent executor needs, bound from the env this host owns. */
function executorRuntimeFor({ hostEnv }: { hostEnv: NodeJS.ProcessEnv }, _optional: Record<string, never> = {}): AgentExecutorRuntimePorts {
  return { spawn: nodeSpawnPort, processes: nodeProcessControl, fileLock: nodeFileLock, writer: nodeAtomicWriter, commandShell: nodeCommandShell({ env: hostEnv }) };
}

interface DaemonStatusBody {
  ok?: boolean;
  version?: string;
}

interface RunResponse {
  run?: { id?: string; state?: string };
  started?: boolean;
}

function assertOk(response: Response, operation: string): Promise<Response> {
  if (response.ok) return Promise.resolve(response);
  return response.text().then((body) => {
    throw new Error(`minimal-host: ${operation} returned HTTP ${response.status}: ${body}`);
  });
}

function sseEventIds(body: string): string[] {
  return [...body.matchAll(/^id: (.+)$/gm)].map((match) => match[1] ?? '');
}

async function main(): Promise<void> {
  const toolBoundary = await runToolBoundaryCanary({});
  // eslint-disable-next-line no-console
  console.log(toolBoundary.marker);
  const dataDir = mkdtempSync(join(tmpdir(), 'jini-minimal-host-'));
  const cancellationCompletions = new Map<string, Promise<unknown>>();
  const startDaemon = () => {
    const runtime = createNativeAgentRuntime({ env: process.env });
    const runtimeExecutorOptions = { runtimeState: runtime.state, hostEnv: runtime.hostEnv,
      codexDisablePlugins: runtime.codex.disablePlugins === true, piGracefulShutdownMs: runtime.pi.gracefulShutdownMs ?? 5000 };
    return createLocalNodeDaemon({
      dataDir,
      // Provider tool turns and the base-URL guard are host-bound: the server preset ships no implementation.
      toolTurns: { anthropic: runAnthropicToolTurn, openai: runOpenAiToolTurn, azure: runAzureToolTurn, google: runGoogleToolTurn, ollama: runOllamaToolTurn },
      // The proxy serves exactly these providers: the host picks the vendors, the daemon and server list none.
      proxyProviders: [createAnthropicProxyRegistration(), createOpenAiProxyRegistration(), createAzureProxyRegistration(), createGoogleProxyRegistration(), createOllamaProxyRegistration()],
      baseUrlGuard: { validate: validateBaseUrl },
      // Process control, file lock and atomic writer are host-bound too: the preset imports no platform implementation.
      osPorts: { spawn: nodeSpawnPort, processes: nodeProcessControl, fileLock: nodeFileLock, writer: nodeAtomicWriter, commandShell: nodeCommandShell, clock: createSystemClock() },
      // The host supplies the SQLite driver; Jini never autoloads it.
      open: (file, options) => new Database(file, options),
      agentExecutor: runtimeExecutorOptions,
      onShutdown: () => runtime.dispose({}),
      packs: [],
      onRunStarted: async ({ request, run, lifecycle }) => {
        if (request.agentId === 'wait-for-cancel') {
          lifecycle.onCancelRequested({ runId: run.id, listener: () => {
            cancellationCompletions.set(
              run.id,
              lifecycle.finish({ runId: run.id, status: 'cancelled', code: null, signal: null, resumable: false }),
            );
          } });
          return;
        }

        if (request.agentId === 'acp-fixture') {
          const bound = createAgentRuntimeBindings({ runtime }) satisfies AgentRuntimePort;
          const agentRuntime: AgentRuntimePort = { ...bound,
            defs: { ...bound.defs, get: ({ id }) => (id === 'acp-fixture' ? acpFixtureDef() : null) },
            launch: { ...bound.launch,
              resolve: () =>
                ({
                  selectedPath: process.execPath,
                  pathResolvedPath: process.execPath,
                  configuredOverridePath: null,
                  launchPath: process.execPath,
                  launchKind: 'selected',
                  childPathPrepend: [],
                  diagnostic: null,
                }) as AgentLaunchResolution,
              applyEnv: ({ env }) => env },
          };
          const executor = createAgentExecutor({ lifecycle, hostEnv: runtime.hostEnv, runtime: executorRuntimeFor({ hostEnv: runtime.hostEnv }), agentRuntime }, {
            acpPermissionHandler: () => ({ outcome: 'selected', optionId: 'allow' }),
          });
          await executor.run({
            runId: run.id,
            agentId: 'acp-fixture',
            prompt: 'complete the minimal-host ACP fixture',
            cwd: process.cwd(),
          });
          return;
        }

        await lifecycle.emit({ runId: run.id, input: { event: 'stdout', data: { chunk: 'minimal-host completed run' } } });
        await lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });
      },
    });
  };

  let daemon = await startDaemon();
  try {
    // A genuine exercise of packed dependencies, not a no-op: this begins with a daemon-status
    // request and then uses the real HTTP run endpoints that are also exposed to consumers.
    await verifyDaemonStatus({ url: daemon.url });
    const completedRunId = await verifyCompletedRun({ url: daemon.url });
    await verifyAcpRun({ url: daemon.url });
    await verifyCancelledRun({ url: daemon.url, cancellationCompletions });

    // New process, same SQLite database: the lifecycle must rebuild its status index and stream
    // the old events. This is the restart/replay proof, not merely a second in-process lookup.
    await daemon.stop();
    daemon = await startDaemon();
    await verifyRestoredRun({ url: daemon.url, completedRunId });
  } finally {
    await daemon.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
  // eslint-disable-next-line no-console
  console.log('MINIMAL_HOST_BOOT_OK');
}

async function verifyDaemonStatus({ url }: { url: string }): Promise<void> {
  const response = await assertOk(
    await fetchWithTimeout({ url: `${url}/api/daemon/status`, timeoutMs: FETCH_TIMEOUT_MS.QUICK }, { init: {} }),
    'GET /api/daemon/status',
  );
  const body = (await response.json()) as DaemonStatusBody;
  if (body.ok !== true) {
    throw new Error(`minimal-host: unexpected /api/daemon/status body: ${JSON.stringify(body)}`);
  }
}

async function verifyCompletedRun({ url }: { url: string }): Promise<string> {
  const create = await assertOk(
    await fetchWithTimeout(
      { url: `${url}/api/runs`, timeoutMs: FETCH_TIMEOUT_MS.QUICK }, { init: {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ contextRef: 'minimal-host-complete', idempotencyKey: 'complete-once' }),
      } },
    ),
    'POST /api/runs',
  );
  const created = (await create.json()) as RunResponse;
  const completedRunId = created.run?.id;
  if (created.run?.state !== 'succeeded' || typeof completedRunId !== 'string') {
    throw new Error(`minimal-host: completed run did not reach succeeded: ${JSON.stringify(created)}`);
  }

  const firstStream = await assertOk(
    await fetchWithTimeout({ url: `${url}/api/runs/${encodeURIComponent(completedRunId)}/events`, timeoutMs: FETCH_TIMEOUT_MS.QUICK }, { init: {} }),
    'GET /api/runs/:id/events',
  );
  const firstStreamBody = await firstStream.text();
  const firstCursors = sseEventIds(firstStreamBody);
  if (firstCursors.length < 3) {
    throw new Error(`minimal-host: initial stream missed durable events: ${firstStreamBody}`);
  }

  const reconnected = await assertOk(
    await fetchWithTimeout(
      { url: `${url}/api/runs/${encodeURIComponent(completedRunId)}/events`, timeoutMs: FETCH_TIMEOUT_MS.QUICK }, { init: { headers: { 'last-event-id': firstCursors[0] ?? '' } } },
    ),
    'GET /api/runs/:id/events reconnect',
  );
  const reconnectedBody = await reconnected.text();
  if (!reconnectedBody.includes('event: stdout') || !reconnectedBody.includes('event: end')) {
    throw new Error(`minimal-host: reconnect did not replay remaining events: ${reconnectedBody}`);
  }

  return completedRunId;
}

async function verifyAcpRun({ url }: { url: string }): Promise<void> {
  const acp = await assertOk(
    await fetchWithTimeout(
      { url: `${url}/api/runs`, timeoutMs: FETCH_TIMEOUT_MS.QUICK }, { init: {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ contextRef: 'minimal-host-acp', agentId: 'acp-fixture' }),
      } },
    ),
    'POST /api/runs ACP fixture',
  );
  const acpBody = (await acp.json()) as RunResponse;
  const acpRunId = acpBody.run?.id;
  if (typeof acpRunId !== 'string') {
    throw new Error(`minimal-host: ACP fixture did not create a run: ${JSON.stringify(acpBody)}`);
  }
  const acpStream = await assertOk(
    await fetchWithTimeout({ url: `${url}/api/runs/${encodeURIComponent(acpRunId)}/events`, timeoutMs: FETCH_TIMEOUT_MS.QUICK }, { init: {} }),
    'GET /api/runs/:id/events ACP fixture',
  );
  const acpStreamBody = await acpStream.text();
  if (!acpStreamBody.includes('minimal-host ACP completed run') || !acpStreamBody.includes('event: end')) {
    throw new Error(`minimal-host: ACP fixture did not stream to completion: ${acpStreamBody}`);
  }
}

async function verifyCancelledRun({ url, cancellationCompletions }: { url: string; cancellationCompletions: Map<string, Promise<unknown>> }): Promise<void> {
  const waiting = await assertOk(
    await fetchWithTimeout(
      { url: `${url}/api/runs`, timeoutMs: FETCH_TIMEOUT_MS.QUICK }, { init: {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ contextRef: 'minimal-host-cancel', agentId: 'wait-for-cancel' }),
      } },
    ),
    'POST /api/runs waiting',
  );
  const waitingBody = (await waiting.json()) as RunResponse;
  const waitingRunId = waitingBody.run?.id;
  if (waitingBody.run?.state !== 'running' || typeof waitingRunId !== 'string') {
    throw new Error(`minimal-host: waiting run did not start: ${JSON.stringify(waitingBody)}`);
  }
  await assertOk(
    await fetchWithTimeout(
      { url: `${url}/api/runs/${encodeURIComponent(waitingRunId)}/cancel`, timeoutMs: FETCH_TIMEOUT_MS.QUICK }, { init: {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'minimal-host cancellation check' }),
      } },
    ),
    'POST /api/runs/:id/cancel',
  );
  const cancellation = cancellationCompletions.get(waitingRunId);
  if (cancellation === undefined) throw new Error('minimal-host: cancellation driver was not invoked');
  await cancellation;
}

async function verifyRestoredRun({ url, completedRunId }: { url: string; completedRunId: string }): Promise<void> {
  const restored = await assertOk(
    await fetchWithTimeout({ url: `${url}/api/runs/${encodeURIComponent(completedRunId)}`, timeoutMs: FETCH_TIMEOUT_MS.QUICK }, { init: {} }),
    'GET /api/runs/:id after restart',
  );
  const restoredBody = (await restored.json()) as RunResponse;
  if (restoredBody.run?.state !== 'succeeded') {
    throw new Error(`minimal-host: durable state was not restored: ${JSON.stringify(restoredBody)}`);
  }
  const replayed = await assertOk(
    await fetchWithTimeout({ url: `${url}/api/runs/${encodeURIComponent(completedRunId)}/events`, timeoutMs: FETCH_TIMEOUT_MS.QUICK }, { init: {} }),
    'GET /api/runs/:id/events after restart',
  );
  if (!(await replayed.text()).includes('event: end')) {
    throw new Error('minimal-host: durable event replay missed terminal event after restart');
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
