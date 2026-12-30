import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createAgentSession, getAgentDir, resizeImage, SessionManager, type AgentSession, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import { mapPiRpcEvent, NativeDeleteTurn } from '@jini-ai/agent-runtime/harness-hooks';
import type { AgentHarness, AgentHarnessEvent, AgentHarnessOptions, AgentHarnessResult, AgentHarnessTool, AgentHarnessTurn } from './contracts.js';
import { splitAttachments } from './attachments.js';
import { createProviderRuntime, selectProvider } from './provider.js';
import { loadResources } from './resources.js';
import { inChatSession, type ChatSession } from './sessions.js';
import { shellTools } from './shell.js';
import { unattendedDelete } from './shell-policy.js';
import { scrubValue } from './stream-redaction.js';

export type {
  AgentHarness, AgentHarnessBinding, AgentHarnessCredentials, AgentHarnessEngine, AgentHarnessEvent,
  AgentHarnessFactory, AgentHarnessMcpServer, AgentHarnessOptions, AgentHarnessProvider,
  AgentHarnessResult, AgentHarnessTool, AgentHarnessTurn,
} from './contracts.js';
export { deleteAgentHarnessSession } from './sessions.js';

/** Pi's session header and entries, enough to rebuild the session in memory. */
type PiSnapshot = NonNullable<Parameters<typeof SessionManager.inMemory>[2]>;

function openManager(cwd: string, turn: AgentHarnessTurn, model: AgentSession['model'], chat: ChatSession<PiSnapshot> | undefined) {
  if (chat?.data) return SessionManager.inMemory(cwd, undefined, chat.data);
  const manager = SessionManager.inMemory(cwd);
  addHistory(manager, turn, model);
  return manager;
}

function snapshot(manager: SessionManager): PiSnapshot {
  const header = manager.getHeader();
  return [...(header ? [header] : []), ...manager.getEntries()];
}

function turnEvents(turn: AgentHarnessTurn, key: string) {
  const ctx = { runStartedAt: Date.now(), sentFirstToken: { value: false } };
  let failed = false;
  let extensionFailed = false;
  function send(event: AgentHarnessEvent) {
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

function addHistory(manager: SessionManager, turn: AgentHarnessTurn, model: AgentSession['model']) {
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

/**
 * Pi replaces an image it cannot prepare with a note to the model. Fail instead, before it is sent.
 * @throws Naming the file the model would not have received.
 */
async function promptImages(files: ReturnType<typeof splitAttachments>['images']) {
  return Promise.all(files.map(async ({ name, mediaType, data }) => {
    if (!await resizeImage(Buffer.from(data, 'base64'), mediaType)) {
      throw new Error(`The attachment ${name} (${mediaType}) is not an image the model can read.`);
    }
    return { type: 'image' as const, mimeType: mediaType, data };
  }));
}

async function prompt(session: AgentSession, turn: AgentHarnessTurn, events: ReturnType<typeof turnEvents>) {
  const abort = () => {
    void session.abort().catch(error => {
      const message = error instanceof Error ? error.message : 'Could not abort the Pi session.';
      events.send({ event: 'agent', payload: { type: 'error', message } });
    });
  };
  turn.signal?.addEventListener('abort', abort, { once: true });
  const unsubscribe = session.subscribe(event => events.map(event));
  try {
    await session.bindExtensions({
      onError: event => events.map({ type: 'extension_error', error: event.error }),
    });
    const files = splitAttachments(turn.attachments, session.model?.input.includes('image') ?? false);
    const images = await promptImages(files.images);
    if (!turn.signal?.aborted) await session.prompt(turn.prompt + files.text, { expandPromptTemplates: false, images });
  } finally {
    turn.signal?.removeEventListener('abort', abort);
    unsubscribe();
    await session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
  }
}

function piTool(tool: AgentHarnessTool): ToolDefinition {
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

function turnWorkspace(options: AgentHarnessOptions, turn: AgentHarnessTurn) {
  const cwd = resolve(options.cwd ?? process.cwd());
  const deletes = new NativeDeleteTurn(options.deleteApproval ?? unattendedDelete, turn.runId ?? randomUUID(), cwd);
  return { cwd, deletes };
}

async function openPiSession(options: AgentHarnessOptions, workspace: ReturnType<typeof turnWorkspace>,
  provider: Awaited<ReturnType<typeof createProviderRuntime>>, scratch: string, manager: SessionManager) {
  const { cwd, deletes } = workspace;
  const { resources, settings } = await loadResources(options, cwd, getAgentDir(), scratch);
  return createAgentSession({
    cwd, model: provider.model, modelRuntime: provider.runtime,
    sessionManager: manager, resourceLoader: resources, settingsManager: settings,
    customTools: [...(options.tools ?? []).map(piTool), ...shellTools(cwd, settings, deletes, options.apiKey)],
  });
}

function turnResult(turn: AgentHarnessTurn, failed: boolean): AgentHarnessResult {
  if (turn.signal?.aborted) return { reason: 'cancelled' };
  return { reason: failed ? 'error' : 'done' };
}

function failedTurn(turn: AgentHarnessTurn, events: ReturnType<typeof turnEvents>, error: unknown): AgentHarnessResult {
  const result = turnResult(turn, true);
  if (result.reason === 'error') {
    events.send({ event: 'agent', payload: { type: 'error', message: error instanceof Error ? error.message : 'Pi harness turn failed.' } });
  }
  return result;
}

async function runPi(options: AgentHarnessOptions, selected: ReturnType<typeof selectProvider>, turn: AgentHarnessTurn,
  chat: ChatSession<PiSnapshot> | undefined): Promise<AgentHarnessResult> {
  const workspace = turnWorkspace(options, turn);
  const events = turnEvents(turn, options.apiKey);
  if (turn.signal?.aborted) return { reason: 'cancelled' };
  const scratch = await mkdtemp(join(tmpdir(), 'jini-agent-harness-'));
  let session: AgentSession | undefined;
  let disposeRuntime: (() => Promise<void>) | undefined;
  try {
    const provider = await createProviderRuntime(options, selected);
    disposeRuntime = () => provider.runtime.dispose();
    const manager = openManager(workspace.cwd, turn, provider.model, chat);
    ({ session } = await openPiSession(options, workspace, provider, scratch, manager));
    await prompt(session, turn, events);
    const result = turnResult(turn, events.failed());
    await chat?.save(snapshot(manager), result.reason === 'done');
    return result;
  } catch (error) {
    return failedTurn(turn, events, error);
  } finally {
    workspace.deletes.end();
    session?.dispose();
    await disposeRuntime?.();
    await rm(scratch, { recursive: true, force: true });
  }
}

export function createAgentHarness(options: AgentHarnessOptions): AgentHarness {
  const settings = { ...options };
  const selected = selectProvider(settings);
  return {
    run: turn => inChatSession<PiSnapshot>({ options: settings, engine: 'pi', turn },
      (current, chat) => runPi(settings, selected, current, chat)),
  };
}
