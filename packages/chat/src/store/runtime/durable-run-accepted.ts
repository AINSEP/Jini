/**
 * @file The accepted-request rules of the durable run store: what a browser may hand in, how it is
 * masked before it is stored, when a reused reply id still means the same question, and the locked,
 * owner-checked conversation every new run is written under. Internal; the store and import own it.
 */
import { acceptedInputEvent, acceptedInputUserEvent } from "../../core/accepted-input.js";
import { redactUserMessage, redactUserText } from "../../core/user-text-redaction.js";
import { runLockKey } from "../../core/durable-runs/run-lock.js";
import type { ChatMessage } from "../../core/index.js";
import type { DurableRun, DurableRunStore, RunIdPolicy } from "../../core/durable-runs/ports.js";
import type { RunRef } from "../../core/durable-runs/ledger-contracts.js";
import { chatSlotLockKey } from "../sql/store-rows.js";
import type { ChatStore } from "../ports.js";
import type { AssistantReplyRedactionOptions } from '../assistant-reply-redaction.js';
import { createChatHistoryStore } from "./chat-history-store.js";
import { selectAttempt, type RunKernel } from "./durable-run-queries.js";

export type Deps = { kernel: RunKernel; isDaemonRunId: RunIdPolicy; redaction: AssistantReplyRedactionOptions };
export type Accept = Parameters<DurableRunStore["accept"]>[0];

export const RUN_INPUT_CONFLICT = "This reply ID already belongs to a different request. Send it again as a new message.";
/** A reused reply id arrived with other input. `runId` is the run that keeps the id. */
export class RunInputConflictError extends Error {
  readonly code = "run_input_conflict";
  readonly runId: string;
  constructor({ runId }: { runId: string }) { super(RUN_INPUT_CONFLICT); this.runId = runId; }
}

function isAcceptedUserShape({ message }: { message: ChatMessage }, _optional = {}): boolean {
  if (!message || typeof message.id !== "string" || !message.id) return false;
  if (message.role !== "user" || typeof message.content !== "string") return false;
  return message.createdAt === undefined || Number.isFinite(message.createdAt);
}

/** Directory existence is host policy; the neutral store validates only its message contract. */
function validAcceptedFolders({ folders }: { folders: unknown }, _options = {}): boolean {
  return Array.isArray(folders) && folders.every(path => typeof path === 'string' && path.length > 0);
}

function areAcceptedAttachments({ attachments }: { attachments: unknown }, _optional = {}): boolean {
  return Array.isArray(attachments) && attachments.every((attachment) => {
    if (!attachment || typeof attachment.path !== "string" || typeof attachment.name !== "string") return false;
    return attachment.kind === "file" || attachment.kind === "image";
  });
}

/** Both top-level and queued user inputs obey the same reference contract. */
function validateAcceptedMetadata({ message }: { message: Pick<ChatMessage, 'folders' | 'attachments'> }, _options = {}): void {
  if (message.folders !== undefined && !validAcceptedFolders({ folders: message.folders })) throw new Error("Invalid accepted user folders");
  if (message.attachments !== undefined && !areAcceptedAttachments({ attachments: message.attachments }, {})) throw new Error("Invalid accepted user attachments");
}

/** Preserve only accepted user receipts; a browser cannot supply assistant lifecycle events.
 * Receipt text uses the same guard as ordinary user text; folder data remains byte-exact.
 */
function acceptedReceiptFields({ message }: { message: ChatMessage }, _options = {}): Pick<ChatMessage, 'events'> {
  if (!Array.isArray(message.events)) return {};
  const events = message.events.flatMap(event => {
    if (!event || typeof event !== 'object') return [];
    const input = acceptedInputEvent({ event })?.data;
    if (!input) return [];
    validateAcceptedMetadata({ message: input });
    const safe = redactUserMessage({ message: { role: 'user', content: input.text } }).message;
    return [acceptedInputUserEvent({ input: { ...input, text: safe.content } }, { receipt: 'accepted' })];
  });
  return events.length ? { events } : {};
}

export function acceptedUserMessage(
  { request, now }: { request: DurableRun["request"]; now: number }, _optional = {},
): ChatMessage | null {
  const context = JSON.parse(request.contextRef) as { userMessage?: ChatMessage };
  // Older clients supplied only a prompt; never invent a user identity from that transcript.
  const message = context.userMessage;
  if (message === undefined) return null;
  if (!isAcceptedUserShape({ message }, {})) throw new Error("Invalid accepted user message");
  validateAcceptedMetadata({ message });
  // User input cannot claim assistant lifecycle events. Keep the same identity and payload
  // as its browser PUT, including the original clock and attachment order.
  return { id: message.id, role: "user", content: message.content, createdAt: message.createdAt ?? now,
    ...acceptedReceiptFields({ message }),
    ...(message.folders ? { folders: message.folders } : {}),
    ...(message.attachments ? { attachments: message.attachments } : {}) };
}

function hasMaskedRequestChange({ content, prompt, receiptsChanged }: {
  content: ReturnType<typeof redactUserText> | null;
  prompt: ReturnType<typeof redactUserText> | null;
  receiptsChanged: boolean;
}, _optional = {}): boolean {
  return Boolean(content?.secretRedacted || prompt?.secretRedacted || receiptsChanged);
}

function maskedUserMessageFields({ context, userMessage, receipts, content }: {
  context: { userMessage?: ChatMessage };
  userMessage: Partial<Omit<ChatMessage, 'events'>>;
  receipts: Pick<ChatMessage, 'events'>;
  content: ReturnType<typeof redactUserText> | null;
}, _optional = {}) {
  if (!context.userMessage) return {};
  return { userMessage: { ...userMessage, ...receipts, ...(content ? { content: content.text } : {}) } };
}

/** The request as it is stored for recovery and replay. The user row is masked when it is written; the request carries
 * the same text (the user message and the prompt built from it), so it is masked before it is serialized at all.
 * A request with nothing to mask is returned as it came. */
export function maskedRequest({ request }: { request: DurableRun["request"] }, _optional = {}): DurableRun["request"] {
  const context = JSON.parse(request.contextRef) as { userMessage?: ChatMessage; prompt?: unknown };
  const mask = (text: unknown) => typeof text === "string" ? redactUserText({ text }) : null;
  const content = mask(context.userMessage?.content);
  const prompt = mask(context.prompt);
  const receipts = context.userMessage ? acceptedReceiptFields({ message: context.userMessage }) : {};
  const receiptsChanged = JSON.stringify(receipts.events) !== JSON.stringify(context.userMessage?.events);
  if (!hasMaskedRequestChange({ content, prompt, receiptsChanged })) return request;
  // Recovery/replay must use the same sanitized receipts as the accepted user's chat row.
  const userMessage: Partial<ChatMessage> = { ...context.userMessage };
  delete userMessage.events;
  return { ...request, contextRef: JSON.stringify({ ...context,
    ...maskedUserMessageFields({ context, userMessage, receipts, content }),
    ...(prompt ? { prompt: prompt.text } : {}) }) };
}

/** The attempt row a first acceptance stores; the request is masked before it is serialized. */
export function acceptedAttemptRow({ required }: { required: Accept }, _optional = {}) {
  return {
    message_id: required.messageId, engine: "daemon", accepted_json: JSON.stringify(maskedRequest({ request: required.request }, {})),
    recovery_count: 0, recovery_deadline: null, last_progress_at: required.now, cancel_reason: null,
    recovery_elapsed_ms: 0, attempt_started_at: required.now,
    session_id: null, session_confirmed: 0, child_pid: null, child_started_at: null, attempt_base_json: "[]",
  };
}

/** Slot and run locks, then the owner-scoped conversation; null when the caller does not own it. */
export async function lockOwnedConversation(
  { deps, required }: { deps: Deps; required: RunRef & { principalId: string; workspaceId: string } }, _options = {},
): Promise<ChatStore | null> {
  const { kernel, isDaemonRunId } = deps;
  await kernel.lockKey(chatSlotLockKey({ conversationId: required.conversationId }));
  await kernel.lockKey(runLockKey(required));
  const history = createChatHistoryStore({ kernel, isDaemonRunId, scope: { scopeId: required.workspaceId, ownerKind: "user", ownerId: required.principalId } }, {});
  return await history.get({ id: required.conversationId }) ? history : null;
}

/** The parts of a user message that make it a different question. */
function askedMessage({ user }: { user: ChatMessage }, _optional = {}): unknown[] {
  const { id, content, attachments = [], folders = [] } = user;
  return [id, content, attachments.map(item => item.path), folders, acceptedReceiptFields({ message: user }).events ?? []];
}

/** What the person asked, not how the launch was assembled: a retry rebuilds prompts, bind tokens
 * and page context, but sends the same user message. Older clients send only a prompt. */
function askedInput({ request }: { request: DurableRun["request"] }, _optional = {}) {
  const context = JSON.parse(maskedRequest({ request }, {}).contextRef) as { userMessage?: ChatMessage; prompt?: unknown };
  const user = context.userMessage;
  const input = user ? askedMessage({ user }) : [typeof context.prompt === "string" ? context.prompt : request.contextRef];
  return { hasUser: user !== undefined, key: JSON.stringify([request.agentId ?? null, ...input]) };
}

/** @throws RunInputConflictError when the saved run was accepted for other input. */
export async function assertSameInput(
  { deps, existing, request }: { deps: Deps; existing: DurableRun; request: DurableRun["request"] }, _optional = {},
): Promise<void> {
  // No saved acceptance (a legacy row or a stop that beat acceptance): there is nothing to compare.
  if (!await selectAttempt({ kernel: deps.kernel, messageId: existing.messageId })) return;
  const saved = askedInput({ request: existing.request });
  const asked = askedInput({ request });
  // A stop can save a request rebuilt from the transcript, which never holds the user message.
  if (existing.cancelReason && !saved.hasUser) return;
  if (saved.key !== asked.key) throw new RunInputConflictError({ runId: existing.runId });
}
