import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import type { Event, EventPermissionAsked, OpencodeClient } from '@opencode-ai/sdk/v2';
import { classifyDeleteShell, NativeDeleteTurn } from '@jini-ai/agent-runtime/harness-hooks';
import { orFallback } from '@jini-ai/core/errors/idioms';
import type { AgentHarnessOptions, AgentHarnessResult, AgentHarnessTurn } from '../../contracts.js';
import { scrubValue } from '../../stream-redaction.js';
import { unattendedDelete } from '../../shell-policy.js';
import { opencodeProviderId } from './config.js';
import { openCodeEvents } from './events.js';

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

function replayPrompt(turn: AgentHarnessTurn, key: string) {
  const history = turn.history?.map(({ role, content }) => `<${role}>\n${content}\n</${role}>`).join('\n');
  const prompt = history ? `<conversation_history>\n${history}\n</conversation_history>\n\n${turn.prompt}` : turn.prompt;
  return scrubValue(prompt, key);
}

interface OpenCodeTurn {
  client: OpencodeClient;
  cwd: string;
  options: AgentHarnessOptions;
  turn: AgentHarnessTurn;
}

function rememberWorkdir(event: Event, workdirs: Map<string, string>) {
  if (event.type !== 'message.part.updated' || event.properties.part.type !== 'tool') return;
  const { state, callID } = event.properties.part;
  if ('workdir' in state.input && typeof state.input.workdir === 'string') workdirs.set(callID, state.input.workdir);
}

async function consume({ client, cwd, options, turn }: OpenCodeTurn, sessionID: string, signal: AbortSignal) {
  const events = openCodeEvents(turn, options.apiKey);
  const deleteTurn = new NativeDeleteTurn(options.deleteApproval ?? unattendedDelete, turn.runId ?? randomUUID(), cwd);
  const workdirs = new Map<string, string>();
  const model = { providerID: opencodeProviderId, modelID: options.model };
  let prompted = false;
  async function handle(event: Event) {
    switch (event.type) {
      case 'server.connected':
        if (prompted) break;
        prompted = true;
        events.send({ type: 'status', label: 'model', model: `${options.provider}/${options.model}` });
        await client.session.promptAsync({
          sessionID, model, agent: 'build', parts: [{ type: 'text', text: replayPrompt(turn, options.apiKey) }],
        }, { signal, throwOnError: true });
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
    }
    if (signal.aborted) return { reason: 'cancelled' as const };
    throw new Error('OpenCode closed the event stream.');
  } finally {
    deleteTurn.end();
  }
}

async function closeSession({ client, options, turn }: OpenCodeTurn, sessionID: string) {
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
  await orFallback({
    work: () => client.session.delete({ sessionID }, { signal: AbortSignal.timeout(3_000), throwOnError: true }),
    fallback: undefined, step: 'remove the OpenCode session',
  }, { observe });
}

export async function runOpenCodeTurn(input: OpenCodeTurn): Promise<AgentHarnessResult> {
  const { client, turn } = input;
  const lifetime = new AbortController();
  const signal = turn.signal ? AbortSignal.any([lifetime.signal, turn.signal]) : lifetime.signal;
  if (signal.aborted) return { reason: 'cancelled' };
  const { data: session } = await client.session.create({ permission: permissions }, { throwOnError: true, signal });
  try {
    return await consume(input, session.id, signal);
  } finally {
    lifetime.abort();
    await closeSession(input, session.id);
  }
}
