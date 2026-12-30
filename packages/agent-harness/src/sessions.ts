import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { afterSettled } from '@jini-ai/core/errors/idioms';
import type { AgentHarnessEngine, AgentHarnessOptions, AgentHarnessResult, AgentHarnessTurn } from './contracts.js';

type Messages = NonNullable<AgentHarnessTurn['history']>;

/** One stored chat: what the host's history looked like, and the engine's own record of the session. */
interface StoredSession<Data> {
  history: Messages;
  prompt: string;
  reply: string;
  /** False when the turn failed or stopped, so the host may show something else as the reply. */
  done: boolean;
  data: Data;
}

export interface ChatSession<Data> {
  /** The engine's stored session, or undefined when this turn starts a new one. */
  data: Data | undefined;
  save(data: Data, done: boolean): Promise<void>;
}

const engines: readonly AgentHarnessEngine[] = ['opencode', 'pi'];

function sessionFile(directory: string, chatId: string, engine: AgentHarnessEngine) {
  // Hosts choose chat ids freely. A digest is always a safe file name.
  return join(directory, `${createHash('sha256').update(chatId).digest('hex')}.${engine}.json`);
}

const queues = new Map<string, Promise<void>>();

/** Requests for one chat can arrive on different harness instances, so the queue is shared. */
function withChatLock<T>(file: string, work: () => Promise<T>): Promise<T> {
  const current = (queues.get(file) ?? Promise.resolve()).then(work);
  const settled = afterSettled({ promise: current });
  queues.set(file, settled);
  void settled.then(() => { if (queues.get(file) === settled) queues.delete(file); });
  return current;
}

/** Remove everything stored for a chat, for both engines. */
export async function deleteAgentHarnessSession({ sessionDirectory, chatId }: { sessionDirectory: string; chatId: string }): Promise<void> {
  await Promise.all(engines.map(engine => {
    const file = sessionFile(sessionDirectory, chatId, engine);
    return withChatLock(file, () => rm(file, { force: true }));
  }));
}

/** The key is removed from the serialized form, which covers prompts, tool arguments and tool output. */
function withoutKey(value: unknown, key: string): string {
  return JSON.stringify(value).replaceAll(JSON.stringify(key).slice(1, -1), '[redacted]');
}

async function load<Data>(file: string): Promise<StoredSession<Data> | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as StoredSession<Data>;
  } catch (error) {
    // A damaged file is treated like a missing one: the host history seeds a new session.
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

const words = (text: string) => text.replace(/\s+/gu, ' ').trim();

function sameReply(stored: StoredSession<unknown>, rest: Messages) {
  const reply = rest[1];
  if (!reply) return !stored.done || !words(stored.reply);
  return reply.role === 'assistant' && (!stored.done || words(reply.content) === words(stored.reply));
}

/** True when the host history is the stored one plus exactly the last turn. An edit or a regenerate is not. */
function continues(stored: StoredSession<unknown>, history: Messages | undefined): boolean {
  if (!history) return true;
  const known = stored.history.length;
  const rest = history.slice(known);
  return isDeepStrictEqual(history.slice(0, known), stored.history)
    && rest.length <= 2 && rest[0]?.role === 'user' && rest[0].content === stored.prompt
    && sameReply(stored, rest);
}

function collectReply(turn: AgentHarnessTurn) {
  const deltas: string[] = [];
  return {
    text: () => deltas.join(''),
    turn: {
      ...turn,
      onEvent(event) {
        if (event.payload.type === 'text_delta') deltas.push(String(event.payload.delta));
        turn.onEvent?.(event);
      },
    } satisfies AgentHarnessTurn,
  };
}

/**
 * Run a turn against the chat's stored session. Without a chat id and a session directory the work
 * gets no session and the turn behaves as a one-off.
 */
export function inChatSession<Data>(
  { options, engine, turn }: { options: AgentHarnessOptions; engine: AgentHarnessEngine; turn: AgentHarnessTurn },
  work: (turn: AgentHarnessTurn, session: ChatSession<Data> | undefined) => Promise<AgentHarnessResult>,
): Promise<AgentHarnessResult> {
  const { sessionDirectory, apiKey } = options;
  if (!sessionDirectory || !turn.chatId) return work(turn, undefined);
  const file = sessionFile(sessionDirectory, turn.chatId, engine);
  return withChatLock(file, async () => {
    const history = turn.history && JSON.parse(withoutKey(turn.history, apiKey)) as Messages;
    const prompt = JSON.parse(withoutKey(turn.prompt, apiKey)) as string;
    let stored = await load<Data>(file);
    if (stored && !continues(stored, history)) {
      await rm(file, { force: true });
      stored = undefined;
    }
    const reply = collectReply(turn);
    const past: Messages = history ?? (stored
      ? [...stored.history, { role: 'user', content: stored.prompt }, { role: 'assistant', content: stored.reply }]
      : []);
    return work(reply.turn, {
      data: stored?.data,
      async save(data, done) {
        const next: StoredSession<Data> = { history: past, prompt, reply: reply.text(), done, data };
        const draft = `${file}.${randomUUID()}.tmp`;
        await mkdir(sessionDirectory, { recursive: true, mode: 0o700 });
        await writeFile(draft, withoutKey(next, apiKey), { mode: 0o600 });
        await rename(draft, file);
      },
    });
  });
}
