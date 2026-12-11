import { optionalNumber, optionalString, requireInputRecord, requireString, ToolInputError,
  type ToolExecutionContext, type ToolRegistration } from '@jini-ai/core';
import { redactUserText, type RedactUserText } from '../../core/user-text-redaction.js';
import { ContinuationChatError } from '../continuation.js';
import type { ChatConversation, ChatPastMessagePage, ChatStore } from '../ports.js';

type PastChatStore = Pick<ChatStore, 'get' | 'messages' | 'pastMessages'>;
type RunIdentity = { readonly principalId: string; readonly runId: string };
type RunChat = { readonly sessionId: string; readonly store: PastChatStore };

export interface PastChatReadPolicy {
  /** Widen access within the authenticated store. Return true only for an authorized target. */
  allowRead(required: RunIdentity & { readonly currentSessionId: string; readonly sessionId: string }): boolean | Promise<boolean>;
}

export interface PastChatToolPorts {
  /** Resolve the current chat and its owner-bound store from trusted run and execution identity. */
  getRunChat(required: RunIdentity): RunChat | null | Promise<RunChat | null>;
  readonly readPolicy?: PastChatReadPolicy;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const inputSchema = {
  type: 'object', required: ['sessionId'], additionalProperties: false,
  properties: {
    sessionId: { type: 'string', minLength: 1 },
    before: { type: 'string', minLength: 1, description: 'Exclusive message id. Pass nextBefore from the previous page.' },
    limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, default: DEFAULT_LIMIT },
  },
} as const;

function readInput(raw: unknown) {
  const input = requireInputRecord({ input: raw });
  if (Object.keys(input).some(key => !Object.hasOwn(inputSchema.properties, key))) {
    throw new ToolInputError({ message: 'read_past_chat accepts only sessionId, before and limit.' });
  }
  const sessionId = requireString({ input, key: 'sessionId' });
  const before = optionalString({ input, key: 'before' });
  if (before === '') throw new ToolInputError({ message: 'read_past_chat before must be a non-empty message id.' });
  const limit = optionalNumber({ input, key: 'limit' }) ?? DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new ToolInputError({ message: `read_past_chat limit must be an integer from 1 through ${MAX_LIMIT}.` });
  }
  return { sessionId, limit, ...(before === undefined ? {} : { before }) };
}

/** Undefined means unrelated. Null means a linked chat was removed or is outside this store. */
async function linkedAncestor({ current, sessionId, store, signal }: {
  current: ChatConversation; sessionId: string; store: PastChatStore; signal: AbortSignal;
}): Promise<ChatConversation | null | undefined> {
  const seen = new Set([current.id]);
  let next = current.forkedFrom?.sessionId;
  while (next && !seen.has(next)) {
    signal.throwIfAborted();
    seen.add(next);
    const chat = await store.get({ id: next });
    if (next === sessionId) return chat;
    next = chat?.forkedFrom?.sessionId;
  }
  return undefined;
}

async function authorizeRead({ ports, scope, identity, sessionId, signal }: {
  ports: PastChatToolPorts; scope: RunChat; identity: RunIdentity; sessionId: string; signal: AbortSignal;
}): Promise<void> {
  const { store, sessionId: currentSessionId } = scope;
  const current = await store.get({ id: currentSessionId });
  if (!current) throw new ContinuationChatError({ code: 'CHAT_NOT_FOUND' });
  const ancestor = await linkedAncestor({ current, sessionId, store, signal });
  if (ancestor) return;
  if (ancestor === undefined) {
    const widened = await ports.readPolicy?.allowRead({ ...identity, currentSessionId, sessionId });
    if (widened !== true) throw new ContinuationChatError({ code: 'CHAT_NOT_LINKED' });
    if (await store.get({ id: sessionId })) return;
  }
  throw new ContinuationChatError({ code: 'CHAT_NOT_FOUND' });
}

async function readPage({ store, sessionId, ...options }: ReturnType<typeof readInput> & { store: PastChatStore }): Promise<ChatPastMessagePage | null> {
  const { before, limit } = options;
  if (store.pastMessages) return store.pastMessages({ conversationId: sessionId }, options);
  // Compatibility with in-memory and host-owned stores that only implement transcripts.
  const messages = await store.messages({ conversationId: sessionId }, { includeEvents: false });
  const end = before === undefined ? messages.length : messages.findIndex(message => message.id === before);
  if (end < 0) return null;
  return { messages: messages.slice(Math.max(0, end - limit), end), hasMore: end > limit };
}

async function readPastChat({ ctx, ports, redact }: { ctx: ToolExecutionContext; ports: PastChatToolPorts; redact: RedactUserText }) {
  const input = readInput(ctx.input);
  const identity = { principalId: ctx.principal.id, runId: ctx.run.id };
  const scope = await ports.getRunChat(identity);
  if (!scope) throw new ContinuationChatError({ code: 'CHAT_NOT_LINKED' });
  await authorizeRead({ ports, scope, identity, sessionId: input.sessionId, signal: ctx.signal });
  ctx.signal.throwIfAborted();
  const page = await readPage({ store: scope.store, ...input });
  if (!page) throw new ContinuationChatError({ code: 'CHAT_MESSAGE_NOT_FOUND' });
  const messages = page.messages.map(({ id, role, content, createdAt }) => ({ id, role, text: redact({ text: content }).text, time: createdAt ?? null }));
  return { messages, nextBefore: page.hasMore ? messages[0]?.id ?? null : null };
}

/** Register a read-only tool bound to the caller's active chat. */
export function buildReadPastChatRegistration(
  { ports }: { ports: PastChatToolPorts }, { redact = redactUserText }: { redact?: RedactUserText } = {},
): ToolRegistration {
  return {
    descriptor: {
      id: 'read_past_chat', sideEffects: 'none', readOnly: true, inputSchema,
      description: 'Read an earlier chat linked to this continuation. The latest page comes first, with messages in oldest-first order within each page. Use nextBefore as before to read older messages.',
      inputExample: { sessionId: 'previous-chat' },
      metadata: { approval: { class: 'read', confirmation: 'direct' } },
    },
    policy: { authorize: async ({ principal, run }) => await ports.getRunChat({ principalId: principal.id, runId: run.id }) ? 'allow' : 'deny' },
    handler: ctx => readPastChat({ ctx, ports, redact }),
  };
}
