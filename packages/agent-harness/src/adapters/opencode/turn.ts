import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import type { Event, EventPermissionAsked, OpencodeClient } from '@opencode-ai/sdk/v2';
import { classifyDeleteShell, NativeDeleteTurn } from '@jini-ai/agent-runtime/harness-hooks';
import { orFallback } from '@jini-ai/core/errors/idioms';
import type { AgentHarnessOptions, AgentHarnessResult, AgentHarnessTurn } from '../../contracts.js';
import { splitAttachments } from '../../attachments.js';
import { answerQuestions } from '../../questions.js';
import { reviewToolCall } from '../../approvals.js';
import { fromGatedServer, gatedServers } from '../../host-gated.js';
import { getModelInfo } from '../../catalog.js';
import { scrubValue } from '../../stream-redaction.js';
import { unattendedDelete } from '../../shell-policy.js';
import { opencodeProviderId } from './config.js';
import { openCodeEvents } from './events.js';
import { endedTurn, turnBudget, type TurnBudget } from '../../limits.js';
import { sessionReplies } from './usage.js';
import type { TurnSlot } from './relay.js';
import type { ChatSession } from '../../sessions.js';
import { exportSession, importSession, type OpenCodeImport, type OpenCodeSnapshot } from './session.js';

const permissions = [
  { permission: '*', pattern: '*', action: 'allow' as const },
  { permission: 'bash', pattern: '*', action: 'ask' as const },
  { permission: 'edit', pattern: '*', action: 'ask' as const },
];

function nativePaths(value: unknown, cwd: string) {
  if (!Array.isArray(value)) return [];
  return value.flatMap(change => typeof change?.filePath === 'string' && change.type === 'delete'
    ? [resolve(cwd, change.filePath)] : []);
}

async function decide(permission: EventPermissionAsked['properties'], cwd: string, deletes: NativeDeleteTurn, signal: AbortSignal, workdirs: ReadonlyMap<string, string>) {
  const { id, metadata } = permission;
  if (permission.permission === 'bash' && typeof metadata.command === 'string' &&
      classifyDeleteShell(metadata.command).mode !== 'pass') {
    const workdir = permission.tool && workdirs.get(permission.tool.callID);
    const directory = workdir ? resolve(cwd, workdir.replace(/^~(?=[/\\]|$)/u, homedir())) : cwd;
    return deletes.decide(id, { kind: 'shell', command: metadata.command,
      cwd: typeof metadata.cwd === 'string' ? metadata.cwd : directory }, signal);
  }
  if (permission.permission === 'edit') {
    const paths = nativePaths(metadata.files, cwd);
    if (paths.length) return deletes.decide(id, { kind: 'native', tool: 'apply_patch', paths }, signal);
  }
  return undefined;
}

function replayPrompt({ turn, chat }: OpenCodeTurn, key: string) {
  // A resumed session already holds the earlier messages.
  const history = chat?.data ? undefined : turn.history?.map(({ role, content }) => `<${role}>\n${content}\n</${role}>`).join('\n');
  const prompt = history ? `<conversation_history>\n${history}\n</conversation_history>\n\n${turn.prompt}` : turn.prompt;
  return scrubValue(prompt, key);
}

interface OpenCodeTurn {
  client: OpencodeClient;
  cwd: string;
  options: AgentHarnessOptions;
  turn: AgentHarnessTurn;
  target: OpenCodeImport;
  slot: TurnSlot;
  chat: ChatSession<OpenCodeSnapshot> | undefined;
}

function promptParts(input: OpenCodeTurn) {
  const { options, turn } = input;
  const files = splitAttachments(turn.attachments, options.imageInput === true);
  return [
    { type: 'text' as const, text: replayPrompt(input, options.apiKey) + scrubValue(files.text, options.apiKey) },
    ...files.images.map(({ name, mediaType, data }) => ({
      type: 'file' as const, mime: mediaType, filename: name, url: `data:${mediaType};base64,${data}`,
    })),
  ];
}

function rememberWorkdir(event: Event, workdirs: Map<string, string>) {
  if (event.type !== 'message.part.updated' || event.properties.part.type !== 'tool') return;
  const { state, callID } = event.properties.part;
  if ('workdir' in state.input && typeof state.input.workdir === 'string') workdirs.set(callID, state.input.workdir);
}

/** An error raised before the model loop starts is never followed by an idle event. */
async function stopped(client: OpencodeClient, event: Event, sessionID: string, signal: AbortSignal) {
  if (event.type !== 'session.error') return false;
  const { data } = await client.session.status({}, { signal, throwOnError: true });
  return (data[sessionID]?.type ?? 'idle') === 'idle';
}

/**
 * OpenCode also retries an error that cannot succeed, when its text looks like a busy provider.
 * A subagent's session counts too: the turn waits for it, and it uses the same key and account.
 */
function pointlessRetry(event: Event, { current }: TurnSlot) {
  if (event.type !== 'session.status' || event.properties.status.type !== 'retry') return undefined;
  return current?.finalErrors.get(event.properties.sessionID);
}

// Only iterator failures are transport errors. Exceptions while handling a frame retain their cause.
async function* received(stream: AsyncIterable<Event>, onFailure: (error: unknown) => void) {
  try {
    yield* stream;
  } catch (error) {
    onFailure(error);
  }
}

async function consume(input: OpenCodeTurn, sessionID: string, signal: AbortSignal, budget: TurnBudget, turnId: string) {
  const { client, cwd, options, turn } = input;
  // A refused step surfaces as a provider error. The turn reports the limit once, at the end.
  const events = openCodeEvents({ ...turn, onEvent(event) {
    if (event.payload.type !== 'error' || !budget.hit()) turn.onEvent?.(event);
  } }, options.apiKey);
  const deleteTurn = new NativeDeleteTurn(options.deleteApproval ?? unattendedDelete, turnId, cwd);
  const workdirs = new Map<string, string>();
  const model = { providerID: opencodeProviderId, modelID: options.model };
  let prompted = false;
  // Built before the first event, so a file the model cannot take fails without a model request.
  const parts = promptParts(input);
  async function handle(event: Event) {
    switch (event.type) {
      case 'server.connected':
        if (prompted) break;
        prompted = true;
        events.send({ type: 'status', label: 'model', model: `${options.provider}/${options.model}` });
        await client.session.promptAsync({ sessionID, model, agent: 'build', parts,
          ...(turn.systemPrompt ? { system: scrubValue(turn.systemPrompt, options.apiKey) } : {}) }, { signal, throwOnError: true });
        break;
      case 'permission.asked': {
        const reason = await decide(event.properties, cwd, deleteTurn, signal, workdirs);
        await client.permission.reply({ requestID: event.properties.id, reply: reason ? 'reject' : 'once',
          ...(reason ? { message: scrubValue(reason, options.apiKey) } : {}) }, { signal, throwOnError: true });
        break;
      }
      case 'question.asked':
        await client.question.reply({ requestID: event.properties.id,
          answers: await answerQuestions(options.questions, event.properties.questions, { turnId, signal }) },
          { signal, throwOnError: true });
        break;
      default:
        events.map(event, sessionID);
    }
  }
  try {
    const { stream } = await client.event.subscribe({}, { signal, throwOnError: true });
    let readFailure: unknown;
    for await (const event of received(stream, error => { readFailure = error; })) {
      rememberWorkdir(event, workdirs);
      if (event.type === 'session.idle' && event.properties.sessionID === sessionID) {
        return endedTurn(events);
      }
      const finalError = pointlessRetry(event, input.slot);
      if (finalError !== undefined) {
        events.send({ type: 'error', sessionId: sessionID, message: finalError });
        return { reason: 'error' as const };
      }
      await handle(event);
      if (await stopped(client, event, sessionID, signal)) return { reason: 'error' as const };
    }
    if (signal.aborted) return { reason: 'cancelled' as const };
    events.disconnected(sessionID, readFailure);
    return { reason: 'error' as const };
  } finally {
    deleteTurn.end();
  }
}

async function closeSession({ client, options, turn, chat }: OpenCodeTurn, sessionID: string, done: boolean) {
  const observe = ({ error, step }: { error: unknown; step: string }) => {
    const detail = error instanceof Error ? `: ${error.message}` : '';
    const message = scrubValue(`Could not ${step}${detail}.`, options.apiKey);
    turn.onEvent?.({ event: 'agent', payload: { type: 'error', message } });
  };
  if (!done || turn.signal?.aborted) {
    await orFallback({
      work: () => client.session.abort({ sessionID }, { signal: AbortSignal.timeout(3_000), throwOnError: true }),
      fallback: undefined, step: 'abort the OpenCode session',
    }, { observe });
  }
  if (chat) {
    await orFallback({
      work: async () => chat.save(await exportSession(client, sessionID), done),
      fallback: undefined, step: 'store the OpenCode session',
    }, { observe });
  }
  // The stored copy is the only record kept. The server's own copy goes after every turn.
  await orFallback({
    work: () => client.session.delete({ sessionID }, { signal: AbortSignal.timeout(3_000), throwOnError: true }),
    fallback: undefined, step: 'remove the OpenCode session',
  }, { observe });
}

async function openSession({ client, target, chat }: OpenCodeTurn, signal: AbortSignal) {
  if (chat?.data) return importSession(target, chat.data, signal);
  const { data } = await client.session.create({ permission: permissions }, { throwOnError: true, signal });
  return data.id;
}

const serverPrefix = (name: string) => `${name.replace(/[^\w-]/gu, '_')}_`;

/** OpenCode names a server's tool `<server>_<tool>`. The review reads the tool's own name. */
async function ownName(client: OpencodeClient, tool: string) {
  const { data } = await client.mcp.status({}, { throwOnError: true });
  const server = Object.keys(data).find(candidate => tool.startsWith(serverPrefix(candidate)));
  const found = server ? { server, name: tool.slice(serverPrefix(server).length) } : { server: 'opencode', name: tool };
  return { ...found, servers: Object.keys(data) };
}

/** A plugin's tool can be named like a server's tool, so a name OpenCode lists as its own is never gated. */
async function gatedByHost(client: OpencodeClient, options: AgentHarnessOptions, tool: string, servers: string[]) {
  if (!fromGatedServer(tool, servers, gatedServers(options.mcpServers), serverPrefix)) return false;
  const { data } = await client.tool.ids({}, { throwOnError: true });
  return !data.includes(tool);
}

function toolReview({ client, options, cwd, turn }: OpenCodeTurn, context: { turnId: string; signal: AbortSignal }) {
  return async (tool: string, args: unknown) => {
    // Shell commands are asked about through OpenCode's permission events.
    if (tool === 'bash') return undefined;
    const { server, name, servers } = await ownName(client, tool);
    const hostGated = await gatedByHost(client, options, tool, servers);
    const sideEffects = tool.startsWith('jini_host_') ? options.tools?.find(candidate => candidate.name === name)?.sideEffects : undefined;
    return reviewToolCall({ name, server, args, sideEffects, hostGated }, options, { ...context, chatId: turn.chatId, cwd });
  };
}

/** The server's own record is complete before it asks for the next step. Its events can lag. */
function turnHooks(input: OpenCodeTurn, sessionID: string, budget: TurnBudget, context: { turnId: string; signal: AbortSignal }) {
  const resumed = new Set(input.chat?.data?.messages.map(message => message.info.id));
  return {
    sessionID,
    finalErrors: new Map<string, string>(),
    review: toolReview(input, context),
    async admit() {
      if (!budget.limited) return undefined;
      budget.recount(await sessionReplies(input.client, sessionID, resumed));
      return budget.refusal();
    },
  };
}

function limited(turn: AgentHarnessTurn, budget: TurnBudget, result: AgentHarnessResult): AgentHarnessResult {
  const limit = budget.hit();
  if (!limit || result.reason === 'cancelled') return result;
  turn.onEvent?.({ event: 'agent', payload: { type: 'error', message: budget.message(), limit } });
  return { reason: 'error', limit };
}

/** The host's price, else the shared catalog's. Read only when a cost limit needs it. */
async function modelPrice({ options, turn }: OpenCodeTurn) {
  if (options.modelCost || turn.limits?.maxCostUsd === undefined) return options.modelCost;
  // An unreadable catalog leaves the price unknown, which the budget reports.
  return orFallback({ work: async () => (await getModelInfo(options.provider, options.model))?.cost, fallback: undefined,
    step: 'read the model price' }, { observe: () => {} });
}

export async function runOpenCodeTurn(input: OpenCodeTurn): Promise<AgentHarnessResult> {
  const lifetime = new AbortController();
  const signal = input.turn.signal ? AbortSignal.any([lifetime.signal, input.turn.signal]) : lifetime.signal;
  if (signal.aborted) return { reason: 'cancelled' };
  const budget = turnBudget(input.turn.limits, await modelPrice(input));
  const sessionID = await openSession(input, signal);
  let done = false;
  const turnId = input.turn.runId ?? randomUUID();
  input.slot.current = turnHooks(input, sessionID, budget, { turnId, signal });
  try {
    const result = limited(input.turn, budget, await consume(input, sessionID, signal, budget, turnId));
    done = result.reason === 'done';
    return result;
  } finally {
    delete input.slot.current;
    lifetime.abort();
    await closeSession(input, sessionID, done);
  }
}
