import { redactUserText } from './user-text-redaction.js';
import type { StoredAttachment } from "@jini-ai/core/contracts/site/daemon-http";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

/** Who authored a `ChatMessage`. */
export type ChatRole = 'user' | 'assistant';

/**
 * Terminal/non-terminal lifecycle of the run backing an assistant message.
 *
 * Named `ChatRunStatus`, not `RunStatus` (renamed 2026-07-29): `@jini-ai/protocol` owns
 * `RunStatus` for a different shape at a different layer — a richer `{ id, state, ... }` record.
 * This is the flat string union a chat message stamps on itself. While both were called
 * `RunStatus`, every consumer importing both packages had to alias one on import, and nothing
 * stopped the two from being confused at a glance. See archived provenance ledger.
 */
export const CHAT_RUN_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'canceled'] as const;
export type ChatRunStatus = (typeof CHAT_RUN_STATUSES)[number];

const TERMINAL_RUN_STATUSES: ReadonlySet<ChatRunStatus> = new Set(['succeeded', 'failed', 'canceled']);

/** `true` once a run has reached a terminal status (no further events will arrive). */
export function isTerminalRunStatus({ status }: { status: ChatRunStatus | undefined }): boolean {
  return status !== undefined && TERMINAL_RUN_STATUSES.has(status);
}

/** A file or image a user turn carries. `order` is user-visible; older items may omit it. */
export type ChatAttachment = StoredAttachment;

export interface SecretRedactionSignal {
  readonly secretRedacted: true;
  readonly count: number;
}

/**
 * A single turn in a conversation. This is the generic subset of OD's
 * `ChatMessage` (`packages/contracts/src/api/chat.ts`): product-shaped
 * fields (`sessionMode`, `runContext`, `appliedPluginSnapshot`,
 * `producedFiles`, `commentAttachments`, `feedback`, ...) are dropped — a
 * host layers those on top via its own message extension, not this type.
 */
export interface ChatMessage {
  /** A normal send stays outside recall until the transport accepts it. */
  inputPending?: boolean;
  /** Transient safe receipt; storage requires no new column. */
  secretRedaction?: SecretRedactionSignal;
  id: string;
  role: ChatRole;
  content: string;
  agentId?: string;
  agentName?: string;
  events?: AgentEvent[];
  createdAt?: number;
  runId?: string;
  runStatus?: ChatRunStatus;
  /**
   * True when this message's failed run can be recovered by resuming the
   * agent's existing session rather than only restarting from scratch.
   */
  resumable?: boolean;
  lastRunEventId?: string;
  startedAt?: number;
  endedAt?: number;
  /** Picked directory paths, kept byte-exact and separate from upload references. */
  folders?: string[];
  attachments?: ChatAttachment[];
}

/** An incoming CLI message is never an owner input, approval, or attachable assistant run. */
export function peerChatMessage({ id, uuid, sender, text, reply, runId, mailbox }: {
  id: string; uuid: string; sender: string; text: string; reply?: string | undefined; runId: string; mailbox?: boolean;
}): ChatMessage {
  const name = redactUserText({ text: sender }).text.replace(/[^\p{L}\p{N} ._-]/gu, '_');
  const content = 'Peer message from ' + name + '\n\n' + peerText({ value: text })
    + (reply ? (mailbox ? '\n\nAutomatic reply\n\n' : '\n\nClaude replied\n\n') + peerText({ value: reply }) : '');
  return {
    id, role: 'assistant', agentName: mailbox ? 'Mailbox peer' : 'Claude peer', content,
    events: [{ kind: 'ext', name: 'peer_message', data: { sender: name, uuid, runId } }, { kind: 'text', text: content }],
  };
}

// Keep untrusted markdown, including action links, inside a literal text block.
function peerText({ value }: { value: string }): string {
  const { text } = redactUserText({ text: value });
  let width = 3;
  for (const match of text.matchAll(/`+/g)) width = Math.max(width, match[0].length + 1);
  const fence = '`'.repeat(width);
  return fence + 'text\n' + text + '\n' + fence;
}
