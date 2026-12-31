import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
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
  return resolve(directory, `${createHash('sha256').update(chatId).digest('hex')}.${engine}.json`);
}

// Serialize only disk operations. A turn may itself ask to delete the chat.
interface SessionFile { tail: Promise<void>; users: number; revision: number }
function createSessionFileLocks() {
  const files = new Map<string, SessionFile>();

  return async function withFile<T>(file: string, run: (state: SessionFile) => Promise<T>) {
    const state = files.get(file) ?? { tail: Promise.resolve(), users: 0, revision: 0 };
    files.set(file, state);
    state.users++;
    try { return await run(state); }
    finally {
      state.users--;
      if (state.users === 0 && files.get(file) === state) files.delete(file);
    }
  };
}

// Every harness and the standalone delete operation must see the same file revision.
const withFile = createSessionFileLocks();

function onDisk<T>(state: SessionFile, operation: () => Promise<T>) {
  const result = state.tail.then(operation);
  state.tail = result.then(() => {}, () => {});
  return result;
}

/** Remove everything stored for a chat, for both engines. A turn still running will not write it back. */
export async function deleteAgentHarnessSession({ sessionDirectory, chatId }: { sessionDirectory: string; chatId: string }): Promise<void> {
  await Promise.all(engines.map(engine => {
    const file = sessionFile(sessionDirectory, chatId, engine);
    return withFile(file, state => onDisk(state, async () => {
      await rm(file, { force: true });
      state.revision++;
    }));
  }));
}

/** The key is removed from the serialized form, which covers prompts, tool arguments and tool output. */
function withoutKey(value: unknown, key: string): string {
  return JSON.stringify(value).replaceAll(JSON.stringify(key).slice(1, -1), '[redacted]');
}

/** Written while a turn has no stored session yet, so a delete during the turn can be seen. */
const claim = '{}';

async function load<Data>(file: string): Promise<StoredSession<Data> | undefined> {
  try {
    const stored = JSON.parse(await readFile(file, 'utf8')) as StoredSession<Data>;
    return stored.history ? stored : undefined;
  } catch (error) {
    // A damaged file is treated like a missing one: the host history seeds a new session.
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Replace the file in one step, unless the chat's session was deleted while the turn ran. */
async function replace(file: string, text: string) {
  try { await access(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  const draft = `${file}.${randomUUID()}.tmp`;
  await writeFile(draft, text, { mode: 0o600 });
  await rename(draft, file);
}

const words = (text: string) => text.replace(/\s+/gu, ' ').trim();

function sameReply(stored: StoredSession<unknown>, rest: Messages) {
  const reply = rest[1];
  if (!reply) return !stored.done || !words(stored.reply);
  return reply.role === 'assistant' && (!stored.done || words(reply.content) === words(stored.reply));
}

function isLastTurn(stored: StoredSession<unknown>, rest: Messages) {
  return rest.length <= 2 && rest[0]?.role === 'user' && rest[0].content === stored.prompt;
}

/** True when the host history is the stored one plus exactly the last turn. An edit or a regenerate is not. */
function continues(stored: StoredSession<unknown>, history: Messages | undefined): boolean {
  if (!history) return true;
  const known = stored.history.length;
  const rest = history.slice(known);
  return isDeepStrictEqual(history.slice(0, known), stored.history)
    && isLastTurn(stored, rest) && sameReply(stored, rest);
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
  return withFile(file, state => resume(state, file, apiKey, turn, work));
}

/**
 * Two turns of one chat can run at once. The later save wins, and the next turn's history check
 * starts over if the stored session then misses an exchange.
 */
async function resume<Data>(state: SessionFile, file: string, apiKey: string, turn: AgentHarnessTurn,
  work: (turn: AgentHarnessTurn, session: ChatSession<Data>) => Promise<AgentHarnessResult>): Promise<AgentHarnessResult> {
  const history = turn.history && JSON.parse(withoutKey(turn.history, apiKey)) as Messages;
  const prompt = JSON.parse(withoutKey(turn.prompt, apiKey)) as string;
  const { stored, revision } = await onDisk(state, async () => {
    let stored = await load<Data>(file);
    if (stored && !continues(stored, history)) stored = undefined;
    if (!stored) {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(file, claim, { mode: 0o600 });
    }
    return { stored, revision: state.revision };
  });
  const reply = collectReply(turn);
  const past: Messages = history ?? (stored
    ? [...stored.history, { role: 'user', content: stored.prompt }, { role: 'assistant', content: stored.reply }]
    : []);
  return work(reply.turn, {
    data: stored?.data,
    async save(data, done) {
      const next: StoredSession<Data> = { history: past, prompt, reply: reply.text(), done, data };
      await onDisk(state, async () => {
        if (state.revision === revision) await replace(file, withoutKey(next, apiKey));
      });
    },
  });
}
