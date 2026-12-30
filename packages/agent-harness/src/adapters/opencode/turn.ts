import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import type { Event, EventPermissionAsked, OpencodeClient } from '@opencode-ai/sdk/v2';
import { classifyDeleteShell, NativeDeleteTurn } from '@jini-ai/agent-runtime/harness-hooks';
import { orFallback } from '@jini-ai/core/errors/idioms';
import type { AgentHarnessOptions, AgentHarnessResult, AgentHarnessTurn } from '../../contracts.js';
import { splitAttachments } from '../../attachments.js';
import { scrubValue } from '../../stream-redaction.js';
import { unattendedDelete } from '../../shell-policy.js';
import { opencodeProviderId } from './config.js';
import { openCodeEvents } from './events.js';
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

async function stopped(client: OpencodeClient, sessionID: string, signal: AbortSignal) {
  const { data } = await client.session.status({}, { signal, throwOnError: true });
  return (data[sessionID]?.type ?? 'idle') === 'idle';
}

async function consume(input: OpenCodeTurn, sessionID: string, signal: AbortSignal) {
  const { client, cwd, options, turn } = input;
  const events = openCodeEvents(turn, options.apiKey);
  const deleteTurn = new NativeDeleteTurn(options.deleteApproval ?? unattendedDelete, turn.runId ?? randomUUID(), cwd);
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
        await client.session.promptAsync({ sessionID, model, agent: 'build', parts }, { signal, throwOnError: true });
        break;
      case 'permission.asked': {
        const reason = await decide(event.properties, cwd, deleteTurn, signal, workdirs);
        await client.permission.reply({ requestID: event.properties.id, reply: reason ? 'reject' : 'once',
          ...(reason ? { message: scrubValue(reason, options.apiKey) } : {}) }, { signal, throwOnError: true });
        break;
      }
      case 'question.asked':
        await client.question.reply({ requestID: event.properties.id, answers: event.properties.questions.map(() => []) },
          { signal, throwOnError: true });
        break;
      default:
        events.map(event, sessionID);
    }
  }
  try {
    const { stream } = await client.event.subscribe({}, { signal, throwOnError: true });
    for await (const event of stream) {
      rememberWorkdir(event, workdirs);
      if (event.type === 'session.idle' && event.properties.sessionID === sessionID) {
        return { reason: events.failed() ? 'error' as const : 'done' as const };
      }
      await handle(event);
      // An error raised before the model loop starts is never followed by an idle event.
      if (event.type === 'session.error' && await stopped(client, sessionID, signal)) return { reason: 'error' as const };
    }
    if (signal.aborted) return { reason: 'cancelled' as const };
    throw new Error('OpenCode closed the event stream.');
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
  if (turn.signal?.aborted) {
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

export async function runOpenCodeTurn(input: OpenCodeTurn): Promise<AgentHarnessResult> {
  const lifetime = new AbortController();
  const signal = input.turn.signal ? AbortSignal.any([lifetime.signal, input.turn.signal]) : lifetime.signal;
  if (signal.aborted) return { reason: 'cancelled' };
  const sessionID = await openSession(input, signal);
  let done = false;
  try {
    const result = await consume(input, sessionID, signal);
    done = result.reason === 'done';
    return result;
  } finally {
    lifetime.abort();
    await closeSession(input, sessionID, done);
  }
}
