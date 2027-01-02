import { createEffortCatalog, type EffortOptions } from './effort.js';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createAgentSession, getAgentDir, resizeImage, SessionManager, type AgentSession, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import { mapPiRpcEvent, NativeDeleteTurn } from '@jini-ai/agent-runtime/harness-hooks';
import type { AgentHarness, AgentHarnessEvent, AgentHarnessOptions, AgentHarnessResult, AgentHarnessTool, AgentHarnessTurn } from './contracts.js';
import { splitAttachments } from './attachments.js';
import { answerQuestions, questionParameters, type AgentQuestion } from './questions.js';
import { endedTurn, turnBudget, type TurnBudget } from './limits.js';
import { createProviderRuntime, selectProvider, thinkingLevel } from './provider.js';
import { reviewToolCall, type ApprovalContext } from './approvals.js';
import { loadResources, type ToolReview } from './resources.js';
import { inChatSession, type ChatSession } from './sessions.js';
import { shellTools } from './shell.js';
import { unattendedDelete } from './shell-policy.js';
import { scrubValue } from './stream-redaction.js';
import { providerSafeToolSchema, withSchemaNote } from '@jini-ai/core/provider-tool-schema';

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

function turnEvents(turn: AgentHarnessTurn, key: string, budget: () => TurnBudget | undefined) {
  const ctx = { runStartedAt: Date.now(), sentFirstToken: { value: false } };
  let failed = false;
  let extensionFailed = false;
  let outputLimited = false;
  function send(event: AgentHarnessEvent) {
    // A refused step surfaces as a provider error. The turn reports the limit once, at the end.
    if (event.payload.type === 'error' && budget()?.hit()) return;
    failed ||= event.payload.type === 'error';
    turn.onEvent?.({ event: event.event, payload: scrubValue(event.payload, key) });
  }
  return {
    send,
    failed: () => failed || extensionFailed,
    outputLimited: () => outputLimited,
    map<T extends { type: string }>(raw: T) {
      if (raw.type === 'turn_start') failed = false;
      extensionFailed ||= raw.type === 'extension_error';
      const reply = assistantReply(raw);
      if (reply) outputLimited = reply.stopReason === 'length';
      countStep(reply, budget());
      mapPiRpcEvent({ raw: { ...raw }, send, ctx });
    },
  };
}

interface PiReply { role: string; stopReason?: string; usage: Parameters<TurnBudget['record']>[0] }

function assistantReply(raw: { type: string; message?: unknown }) {
  if (raw.type !== 'message_end') return undefined;
  const message = raw.message as PiReply;
  return message.role === 'assistant' ? message : undefined;
}

function countStep(reply: PiReply | undefined, budget: TurnBudget | undefined) {
  if (reply && reply.stopReason !== 'error' && reply.stopReason !== 'aborted') budget?.record(reply.usage);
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
  const { schema, note } = providerSafeToolSchema({ schema: tool.parameters });
  return {
    name: tool.name, label: tool.name, description: withSchemaNote(tool.description, note) ?? '',
    parameters: schema as ToolDefinition['parameters'],
    async execute(_id, args, signal, _onUpdate, context) {
      const text = await tool.execute(args as Record<string, unknown>, {
        cwd: context.cwd, ...(signal ? { signal } : {}),
      });
      return { content: [{ type: 'text', text }], details: undefined };
    },
  };
}

/** Shell tools ask through their own operations. MCP tools are reviewed under their own names. */
function toolReview(options: AgentHarnessOptions, context: ApprovalContext): ToolReview {
  return async (toolName, args, hostGated) => {
    if (toolName === 'bash' || toolName === 'powershell') return undefined;
    const [prefix = '', server] = /^mcp__(.+?)__/u.exec(toolName) ?? [];
    const name = toolName.slice(prefix.length);
    const hostTool = options.tools?.find(tool => tool.name === toolName);
    const call = { name, server: server ?? (hostTool ? 'host' : 'pi'), args, sideEffects: hostTool?.sideEffects, hostGated };
    return reviewToolCall(call, options, context);
  };
}

/** OpenCode has a question tool of its own. Pi gets one with the same input. */
function questionTool(options: AgentHarnessOptions, turnId: string, stop: AbortController): ToolDefinition {
  return {
    name: 'question', label: 'Question', description: 'Ask the user questions and wait for the answers.',
    parameters: questionParameters as unknown as ToolDefinition['parameters'],
    async execute(_id, args, signal) {
      const { questions } = args as { questions: AgentQuestion[] };
      const answers = await answerQuestions(options.questions, questions, { turnId, signal: signal ?? stop.signal });
      const text = questions.map(({ question }, index) => `${question}\n${answers[index]!.join(', ')}`).join('\n\n');
      return { content: [{ type: 'text', text }], details: undefined };
    },
  };
}

function turnWorkspace(options: AgentHarnessOptions, turn: AgentHarnessTurn) {
  const cwd = resolve(options.cwd ?? process.cwd());
  const turnId = turn.runId ?? randomUUID();
  const deletes = new NativeDeleteTurn(options.deleteApproval ?? unattendedDelete, turnId, cwd);
  const systemPrompt = turn.systemPrompt && scrubValue(turn.systemPrompt, options.apiKey);
  const stop = new AbortController();
  const signal = turn.signal ? AbortSignal.any([turn.signal, stop.signal]) : stop.signal;
  return { cwd, deletes, turnId, systemPrompt, chatId: turn.chatId, signal, stop };
}

async function openPiSession(options: AgentHarnessOptions, workspace: ReturnType<typeof turnWorkspace>,
  provider: Awaited<ReturnType<typeof createProviderRuntime>>, scratch: string, manager: SessionManager) {
  const { cwd, deletes, turnId, chatId, systemPrompt } = workspace;
  const review = toolReview(options, { turnId, chatId, cwd, signal: workspace.signal });
  const { resources, settings } = await loadResources({ options, cwd, agentDir: getAgentDir(), scratch, review }, { systemPrompt });
  const effort = options.reasoningEffort;
  return createAgentSession({
    ...(effort ? { thinkingLevel: thinkingLevel(effort) } : {}),
    cwd, model: provider.model, modelRuntime: provider.runtime,
    sessionManager: manager, resourceLoader: resources, settingsManager: settings,
    customTools: [...(options.tools ?? []).map(piTool), questionTool(options, turnId, workspace.stop), ...shellTools(cwd, settings, deletes, options.apiKey)],
  });
}

function turnResult(turn: AgentHarnessTurn, ended: AgentHarnessResult): AgentHarnessResult {
  return turn.signal?.aborted ? { reason: 'cancelled' } : ended;
}

function failedTurn(turn: AgentHarnessTurn, events: ReturnType<typeof turnEvents>, error: unknown): AgentHarnessResult {
  const result = turnResult(turn, { reason: 'error' });
  if (result.reason === 'error') {
    events.send({ event: 'agent', payload: { type: 'error', message: error instanceof Error ? error.message : 'Pi harness turn failed.' } });
  }
  return result;
}

/** A turn that stopped at a limit says which one, whatever the engine made of the refused step. */
function limited(turn: AgentHarnessTurn, budget: TurnBudget | undefined, result: AgentHarnessResult): AgentHarnessResult {
  const limit = budget?.hit();
  if (!budget || !limit || result.reason === 'cancelled') return result;
  turn.onEvent?.({ event: 'agent', payload: { type: 'error', message: budget.message(), limit } });
  return { reason: 'error', limit };
}

async function runPi(options: EffortOptions, selected: ReturnType<typeof selectProvider>, turn: AgentHarnessTurn,
  chat: ChatSession<PiSnapshot> | undefined): Promise<AgentHarnessResult> {
  const workspace = turnWorkspace(options, turn);
  let budget: TurnBudget | undefined;
  const events = turnEvents(turn, options.apiKey, () => budget);
  if (turn.signal?.aborted) return { reason: 'cancelled' };
  const scratch = await mkdtemp(join(tmpdir(), 'jini-agent-harness-'));
  let session: AgentSession | undefined;
  let disposeRuntime: (() => Promise<void>) | undefined;
  try {
    const provider = await createProviderRuntime(options, selected, () => budget?.refusal(), workspace.signal);
    disposeRuntime = () => provider.runtime.dispose();
    budget = turnBudget(turn.limits, provider.price);
    const manager = openManager(workspace.cwd, turn, provider.model, chat);
    ({ session } = await openPiSession(options, workspace, provider, scratch, manager));
    await prompt(session, { ...turn, signal: workspace.signal }, events);
    workspace.stop.signal.throwIfAborted();
    const result = limited(turn, budget, turnResult(turn, endedTurn(events)));
    await chat?.save(snapshot(manager), result.reason === 'done');
    return result;
  } catch (error) {
    return limited(turn, budget, failedTurn(turn, events, workspace.stop.signal.reason ?? error));
  } finally {
    workspace.deletes.end();
    session?.dispose();
    await disposeRuntime?.();
    await rm(scratch, { recursive: true, force: true });
  }
}

export function createAgentHarness(options: AgentHarnessOptions): AgentHarness {
  const settings = { ...options, loadCatalog: createEffortCatalog(options.loadCatalog, options.provider) };
  const selected = selectProvider(settings);
  return {
    run: turn => inChatSession<PiSnapshot>({ options: settings, engine: 'pi', turn },
      (current, chat) => runPi(settings, selected, current, chat)),
  };
}
