import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import {
  browserDurableSubscriptionPorts, browserTimeoutSchedule, createAssistantTransportClient, followDurableRun,
  type AssistantTransportPorts,
} from '@jini-ai/chat/transports/http';
import type { EgressPolicy } from '@jini-ai/core/contracts/runtime';
import type { RunStartContext } from '@jini-ai/daemon/http';
import { createHttpClient, createNodeGuardedHttpPorts, guardedFetch, type GuardedFetchOptions } from '@jini-ai/platform/http/guarded';
import type { RunAgentPayload } from '@jini-ai/protocol';
import { createLocalNodeDaemon } from '../create-local-node-daemon.js';
import { hostEgressPorts } from './fixtures/host-egress-ports.js';
import { nodeOsPorts } from './fixtures/node-os-ports.js';

/**
 * A second typed turn must always be answered. Real daemon over HTTP, the real chat transport and
 * run follower, and a scripted agent. The first turn ends on a question form, a card-like tool call
 * or plain text; the typed reply is sent the moment the first turn reports done. The scripted agent
 * yields a varying number of macrotasks between events so the stream opens before, during and after
 * the run ends. `SECOND_TURN_ROUNDS` raises the number of conversations for a soak run.
 */
const ROUNDS = Number(process.env.SECOND_TURN_ROUNDS ?? 30);
type Ports = Parameters<typeof followDurableRun>[0];
type Handlers = Ports['handlers'];
type Turn = { text: string; ended: 'done' | 'silent' };

const openSqlite = (file: string, settings: Database.Options = {}) => new Database(file, settings);

const FIRST_TURNS: RunAgentPayload[][] = [
  [{ type: 'text_delta', delta: '<question-form id="q">{"questions":[{"id":"a","label":"Which?","type":"text"}]}</question-form>' }],
  [{ type: 'tool_use', id: 'card', name: 'request_approval', input: {} }, { type: 'tool_result', toolUseId: 'card', content: 'approved' }],
  [{ type: 'text_delta', delta: 'ready' }],
];

const pause = async (ticks: number) => { for (let tick = 0; tick < ticks; tick++) await new Promise(resolve => setImmediate(resolve)); };

/** Starts the script without holding the create request, or holds it until the run has ended. */
function scriptedAgent() {
  let runs = 0;
  return async ({ request, run, lifecycle }: RunStartContext) => {
    const index = runs++;
    const events: RunAgentPayload[] = FIRST_TURNS[Number(request.agentId?.split('-')[1])] ?? [{ type: 'text_delta', delta: 'answer' }];
    const drive = async () => {
      for (const data of events) {
        await pause(index % 4);
        await lifecycle.emit({ runId: run.id, input: { event: 'agent', data } });
      }
      await pause(index % 5);
      await lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });
    };
    if (index % 3 === 0) return drive();
    void drive();
  };
}

/** The test's own calls cross the guarded egress boundary (DR-002), and reach only the daemon's origin. */
function daemonClient(url: string) {
  const policy: EgressPolicy = {
    allowedSchemes: ['http'], denyPrivateAddresses: true, devHostAllowlist: [], loopbackOriginAllowlist: [new URL(url).origin],
    maxRedirects: 0, connectTimeoutMs: 30_000, maxResponseBytes: 4 * 1024 * 1024, maxDecompressedBytes: 4 * 1024 * 1024,
  };
  return createHttpClient({ ...createNodeGuardedHttpPorts({}), policy, userAgent: 'jini-test' });
}

const callDaemon = (url: string, options: GuardedFetchOptions = {}) =>
  guardedFetch({ client: daemonClient(url), url, timeoutMs: 30_000 }, options);

/** The browser's EventSource, over a streamed GET: named events with their data and id. */
function openEvents(url: string): ReturnType<Parameters<typeof browserDurableSubscriptionPorts>[0]['open']> {
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const controller = new AbortController();
  const emit = (kind: string, data: string, lastEventId: string) => {
    for (const listener of listeners.get(kind) ?? []) listener({ data, lastEventId });
  };
  const read = async () => {
    await daemonClient(url).withBody({
      request: { method: 'GET', url, headers: {}, timeoutMs: 30_000, signal: controller.signal },
      consume: async ({ body }) => {
        const decoder = new TextDecoder();
        let buffer = '';
        for await (const chunk of body) {
          buffer += decoder.decode(chunk, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop()!;
          for (const frame of frames) {
            const field = (name: string) => frame.split('\n').find(line => line.startsWith(`${name}: `))?.slice(name.length + 2) ?? '';
            if (field('event')) emit(field('event'), field('data'), field('id'));
          }
        }
      },
    });
  };
  read().catch(() => { if (!controller.signal.aborted) emit('error', '', ''); });
  return {
    readyState: 1,
    close: () => controller.abort(),
    addEventListener: (kind: string, listener: unknown) => { listeners.set(kind, [...(listeners.get(kind) ?? []), listener as (event: unknown) => void]); },
  };
}

function chatTransport(base: string) {
  const notice = (label: string) => ({ kind: 'status' as const, label });
  const notices = { toolStepLimit: notice('limit'), interrupted: notice('interrupted'), neverStarted: notice('never'), canceledLabel: 'canceled', failedLabel: 'failed', terminalDetail: () => 'ended' };
  let ids = 0;
  // Stands in for the host's saved message: terminal once the daemon says the run is.
  const read = async ({ runId }: { runId: string }) => {
    const { run } = await (await callDaemon(`${base}/api/runs/${runId}`)).json() as { run: { state: string } };
    const runStatus = run.state === 'succeeded' ? 'succeeded' as const : 'running' as const;
    return { id: `reply-${runId}`, role: 'assistant' as const, content: '', runId, runStatus, events: [] };
  };
  const ports: AssistantTransportPorts = {
    runsUrl: `${base}/api/runs`, byokTurnUrl: `${base}/api/byok`, byokRunIdPrefix: 'byok-', notices, fetch,
    mintId: () => `id-${ids++}`,
    projectPrompt: ({ prompt }) => prompt,
    projectInput: ({ input }) => input,
    bindRun: () => {}, runBinding: () => undefined,
    followRun: ({ runId, handlers }) => {
      const browser = browserDurableSubscriptionPorts({ request: fetch, open: openEvents, schedule: browserTimeoutSchedule, runPath: ({ runId: id }) => `${base}/api/runs/${id}` });
      followDurableRun({ runId, handlers, notices, bindings: new Map(), ports: { ...browser, read } }, { report: { info: () => {} } });
    },
    acceptRun: ({ body }) => callDaemon(`${base}/api/runs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    agUi: { isAgUiRunId: () => false } as unknown as AssistantTransportPorts['agUi'],
  };
  return createAssistantTransportClient({ ports }).createAssistantTransport({ options: { transport: 'gen-ui' } });
}

/** One typed turn; 'silent' means it neither answered nor failed within the limit. */
async function sendTurn(transport: ReturnType<typeof chatTransport>, agentId: string, conversationId: string, history: { id: string; role: 'user' | 'assistant'; content: string }[]): Promise<Turn> {
  let text = '';
  let done!: (turn: Turn) => void;
  const settled = new Promise<Turn>(resolve => { done = resolve; });
  const timer = setTimeout(() => done({ text, ended: 'silent' }), 5_000);
  const handlers: Handlers = {
    onEvent: event => { if (event.kind === 'text') text += event.text; },
    onDone: () => done({ text, ended: 'done' }),
    onError: error => done({ text: error.message, ended: 'done' }),
  };
  await transport.startRun({ agentId, conversationId, history, signal: new AbortController().signal } as Parameters<typeof transport.startRun>[0], handlers);
  return settled.finally(() => clearTimeout(timer));
}

it('answers the typed turn that follows a question, card or plain turn', { timeout: 300_000 }, async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'jini-second-turn-'));
  const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, open: openSqlite, dataDir, packs: [], onRunStarted: scriptedAgent() });
  try {
    const transport = chatTransport(daemon.url);
    const unanswered: string[] = [];
    for (let round = 0; round < ROUNDS; round++) {
      const conversationId = `conversation-${round}`;
      const first = { id: `u1-${round}`, role: 'user' as const, content: 'first words' };
      await sendTurn(transport, `scripted-${round % FIRST_TURNS.length}`, conversationId, [first]);
      const second = await sendTurn(transport, 'scripted-reply', conversationId,
        [first, { id: `a1-${round}`, role: 'assistant', content: 'reply' }, { id: `u2-${round}`, role: 'user', content: 'typed words' }]);
      if (second.ended !== 'done' || second.text !== 'answer') unanswered.push(`round ${round}: ${second.ended} "${second.text}"`);
    }
    expect(unanswered).toEqual([]);
  } finally {
    await daemon.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
