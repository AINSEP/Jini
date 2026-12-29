import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createAgentSession, getAgentDir, SessionManager, type AgentSession, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import { mapPiRpcEvent, NativeDeleteTurn } from '@jini-ai/agent-runtime';
import type { EmbeddedAgent, EmbeddedAgentEvent, EmbeddedAgentOptions, EmbeddedResult, EmbeddedTool, EmbeddedTurn } from './contracts.js';
import { createProviderRuntime, selectProvider } from './provider.js';
import { loadResources } from './resources.js';
import { shellTools } from './shell.js';
import { unattendedDelete } from './shell-policy.js';
import { scrubValue } from './stream-redaction.js';

export type * from './contracts.js';

function turnEvents(turn: EmbeddedTurn, key: string) {
  const ctx = { runStartedAt: Date.now(), sentFirstToken: { value: false } };
  let failed = false;
  let extensionFailed = false;
  function send(event: EmbeddedAgentEvent) {
    failed ||= event.payload.type === 'error';
    turn.onEvent?.({ event: event.event, payload: scrubValue(event.payload, key) });
  }
  return {
    send,
    failed: () => failed || extensionFailed,
    map<T extends { type: string }>(raw: T) {
      if (raw.type === 'turn_start') failed = false;
      extensionFailed ||= raw.type === 'extension_error';
      mapPiRpcEvent({ raw: { ...raw }, send, ctx });
    },
  };
}

function addHistory(manager: SessionManager, turn: EmbeddedTurn, model: AgentSession['model']) {
  if (!model) return;
  for (const { role, content } of turn.history ?? []) {
    const message = { content: [{ type: 'text' as const, text: content }], timestamp: Date.now() };
    if (role === 'user') {
      manager.appendMessage({ role, ...message });
    } else {
      manager.appendMessage({
        role, ...message, provider: model.provider, api: model.api, model: model.id, stopReason: 'stop',
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      });
    }
  }
}

async function prompt(session: AgentSession, turn: EmbeddedTurn, events: ReturnType<typeof turnEvents>) {
  const abort = () => { void session.abort().catch(() => undefined); };
  turn.signal?.addEventListener('abort', abort, { once: true });
  const unsubscribe = session.subscribe(event => events.map(event));
  try {
    await session.bindExtensions({
      onError: event => events.map({ type: 'extension_error', error: event.error }),
    });
    if (!turn.signal?.aborted) await session.prompt(turn.prompt, { expandPromptTemplates: false });
  } finally {
    turn.signal?.removeEventListener('abort', abort);
    unsubscribe();
    await session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
  }
}

function piTool(tool: EmbeddedTool): ToolDefinition {
  return {
    name: tool.name, label: tool.name, description: tool.description,
    parameters: tool.parameters as ToolDefinition['parameters'],
    async execute(_id, args, signal, _onUpdate, context) {
      const text = await tool.execute(args as Record<string, unknown>, {
        cwd: context.cwd, ...(signal ? { signal } : {}),
      });
      return { content: [{ type: 'text', text }], details: undefined };
    },
  };
}

async function runPi(options: EmbeddedAgentOptions, selected: ReturnType<typeof selectProvider>, turn: EmbeddedTurn): Promise<EmbeddedResult> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const deletes = new NativeDeleteTurn(options.deleteApproval ?? unattendedDelete, turn.runId ?? randomUUID(), cwd);
  const events = turnEvents(turn, options.apiKey);
  if (turn.signal?.aborted) return { reason: 'cancelled' };
  const scratch = await mkdtemp(join(tmpdir(), 'jini-embedded-'));
  let session: AgentSession | undefined;
  let disposeRuntime: (() => Promise<void>) | undefined;
  try {
    const { runtime, model } = await createProviderRuntime(options, selected);
    disposeRuntime = () => runtime.dispose();
    const { resources, settings } = await loadResources(options, cwd, getAgentDir(), scratch);
    const manager = SessionManager.inMemory(cwd);
    addHistory(manager, turn, model);
    ({ session } = await createAgentSession({
      cwd, model, modelRuntime: runtime, sessionManager: manager, resourceLoader: resources, settingsManager: settings,
      customTools: [...(options.tools ?? []).map(piTool), ...shellTools(cwd, settings, deletes, options.apiKey)],
    }));
    await prompt(session, turn, events);
    return { reason: turn.signal?.aborted ? 'cancelled' : events.failed() ? 'error' : 'done' };
  } catch (error) {
    if (turn.signal?.aborted) return { reason: 'cancelled' };
    events.send({ event: 'agent', payload: { type: 'error', message: error instanceof Error ? error.message : 'Embedded Pi turn failed.' } });
    return { reason: 'error' };
  } finally {
    deletes.end();
    session?.dispose();
    await disposeRuntime?.();
    await rm(scratch, { recursive: true, force: true });
  }
}

export function createEmbeddedAgent(options: EmbeddedAgentOptions): EmbeddedAgent {
  const settings = { ...options };
  const selected = selectProvider(settings);
  return { run: turn => runPi(settings, selected, turn) };
}
