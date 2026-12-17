export type { ApprovalAnswer, AnswerReceipt, PendingApproval, ApprovalSource } from '@jini-ai/core/contracts/site/chat-core';
import type { ApprovalAnswer, AnswerReceipt, PendingApproval, ChatTurnStatus } from '@jini-ai/core/contracts/site/chat-core';

export type DoorEvent =
  | { kind: 'text'; text: string }
  | { kind: 'state'; status: ChatTurnStatus }
  | { kind: 'activity'; type: string };

export interface DoorRead {
  /** Exclusive position in this logical run, independent of host and segment cursors. */
  cursor: number;
  events: readonly DoorEvent[];
  /** Full projected assistant text, including output before the cursor. */
  text: string;
  status: ChatTurnStatus;
  done: boolean;
  pending: boolean;
}
export interface ReadInput { runId: string; cursor?: number; waitMs?: number }
export interface SendInput { text: string; conversationId?: string; requestId?: string }
export interface ChatReceipt { conversationId: string; runId: string }
export interface Conversation {
  conversationId: string;
  activeRuns: readonly { runId: string; attemptId?: string; status: ChatTurnStatus }[];
}
export interface DoorChat {
  list(): Promise<readonly Conversation[]>;
  send(input: SendInput): Promise<ChatReceipt>;
  read(input: ReadInput): Promise<DoorRead>;
  stop(input: { runId: string }): Promise<{ status: ChatTurnStatus }>;
  /** Detach only. The host retains execution and cancellation authority. */
  close(): void;
}

type Empty = Record<string, never>;
type Location = { page: string; params?: Record<string, string> };
type Control = { handle: string; role: string; name: string };
export type Card = PendingApproval & { source: string };
type Operation<Input, Output> = { input: Input; output: Output };
/** Wire values only. No callbacks, exchange tokens, page objects or host credentials. */
export interface DoorOperations {
  'chat.list': Operation<Empty, readonly Conversation[]>;
  'chat.send': Operation<SendInput, ChatReceipt>;
  'chat.read': Operation<ReadInput, DoorRead>;
  'chat.stop': Operation<{ runId: string }, { status: ChatTurnStatus }>;
  'approvals.list': Operation<{ runId?: string }, readonly Card[]>;
  'approvals.answer': Operation<ApprovalAnswer, AnswerReceipt>;
  'ui.navigate': Operation<Location, Location>;
  'ui.click': Operation<{ handle: string }, Location>;
  'ui.type': Operation<{ handle: string; text: string }, Location>;
  'ui.read': Operation<{ handle?: string }, { text: string }>;
  'ui.snapshot': Operation<Empty, { controls: readonly Control[]; state: Location }>;
  'ui.screenshot': Operation<{ handle?: string }, { mimeType: 'image/png'; data: string }>;
}
export type DoorTool = keyof DoorOperations;
export type DoorRequest = {
  [K in DoorTool]: { kind: 'call'; id: string; tool: K; isolatedTest?: boolean; input: DoorOperations[K]['input'] }
}[DoorTool];
export type DoorReply = {
  [K in DoorTool]: { kind: 'result'; id: string; tool: K; output: DoorOperations[K]['output'] }
}[DoorTool] | { kind: 'error'; id: string; message: string };

/** One session per renderer. Electron exposes this through the desktop-host preload
 * bridge, web through a managed Playwright page's exposed binding. The renderer pulls
 * again before executing a call so a waiting chat.read cannot block stop or answer. */
export type DoorBinding = (message: { kind: 'next' } | DoorReply) =>
  Promise<DoorRequest | { kind: 'ack' } | { kind: 'closed' }>;
export interface DoorChannel {
  binding: DoorBinding;
  call(request: DoorRequest, signal?: AbortSignal): Promise<DoorReply>;
  close(): void;
}
