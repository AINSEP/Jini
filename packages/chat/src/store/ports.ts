/** Owner-scoped, provider-neutral durable transcripts. See README for paging and composition. */
// The contract stays with chat's message model: placing it in a lower-level dependency would
// require a reverse dependency on ChatMessage or a second, drifting definition of that shape.
// Types only belong here; drivers, database lifetime and migration execution belong to adapters.
import type { ChatMessage } from '../core/messages.js';
import type { ListPage } from '@jini-ai/core/list-page';

export type ChatOwnerKind = 'user' | 'guest';
// Separate owner kinds preserve different disclosure/retention rules: an anonymous identifier is
// a bearer credential stored as a hash, while authenticated account history can be non-expiring.
export type ChatTitleSource = 'fallback' | 'generated' | 'manual';

export interface ChatOwnerScope {
  readonly scopeId: string;
  readonly ownerKind: ChatOwnerKind;
  /** Guest identifier is already hashed by the host. Never a raw bearer token. */
  readonly ownerId: string;
}

export interface ChatForkLink {
  readonly sessionId: string;
  readonly messageId: string;
  /** Epoch milliseconds at which the continuation was created. */
  readonly at: number;
}

export interface ChatContinuationContext {
  readonly sourceTitle: string | null;
  readonly note: string;
}

export interface ChatConversation {
  readonly id: string;
  readonly title: string | null;
  readonly titleSource: ChatTitleSource;
  // Compute counts with the conversation projection; fetching them one conversation at a time
  // would turn a list into N+1 database round trips.
  readonly messageCount: number;
  readonly createdAt: number;
  readonly updatedAt: number;
  /** Epoch milliseconds; absence means retained until explicitly deleted. */
  readonly expiresAt?: number;
  readonly pinned?: boolean;
  readonly forkedFrom?: ChatForkLink;
  readonly continuationContext?: ChatContinuationContext;
}

export interface CreateChatConversationInput {
  readonly id: string;
  readonly title?: string | null;
  readonly titleSource?: ChatTitleSource;
  readonly expiresAt?: number;
  /** A continuation's origin and context are written with the new conversation. */
  readonly forkedFrom?: ChatForkLink;
  readonly continuationContext?: ChatContinuationContext;
}

/** Versioned opaque continuation, not an offset or a driver cursor object. */
export type ChatPageCursor = string;

export interface ChatPageOptions {
  /** Default 50; integer from 1 through 200. */
  readonly limit?: number;
  readonly cursor?: ChatPageCursor;
}

export interface ChatPage<T> {
  readonly items: readonly T[];
  /** Absent when this page has no continuation. */
  readonly nextCursor?: ChatPageCursor;
}

export interface ChatMessagePageInput {
  readonly conversationId: string;
}

export interface ChatPastMessagePage {
  readonly messages: readonly Pick<ChatMessage, 'id' | 'role' | 'content' | 'createdAt'>[];
  readonly hasMore: boolean;
}

export interface ChatSearchInput {
  /** Plain human text, never an FTS expression or SQL fragment. */
  readonly query: string;
  readonly conversationId?: string;
}

export interface ChatSearchHit {
  readonly conversationId: string;
  readonly messageId: string;
  readonly excerpt: string;
  /** Relative relevance within this response only, never cross-provider comparable. */
  readonly score?: number;
}

/** Optional capability. No implementation of this interface is promised in this move. */
export interface ChatSearchCapability {
  readonly consistency: 'immediate' | 'eventual';
  search(
    input: ChatSearchInput,
    options?: ChatPageOptions,
  ): Promise<ChatPage<ChatSearchHit>>;
}

/**
 * Every instance is permanently bound to one immutable owner scope.
 * Required identity/payload arguments and optional policy/paging arguments occupy separate bags.
 * Omitted rename source is manual; omitted touch expiry preserves the persisted expiry.
 * @example store.rename({ id, title }, { source: 'generated' }); store.pageConversations({}, { limit: 50 })
 */
// Binding authentication once removes the per-call opportunity to forget the owner predicate.
// A bare ID may name somebody else's conversation; the store must never expose an unscoped read.
export interface ChatStore {
  /** Bounded history discovery/read capability; always uses this store's immutable owner scope. */
  readonly history?: ChatHistoryReader;
  /** Compatibility read: all owned conversations, updatedAt descending. */
  list(): Promise<ChatConversation[]>;
  /** Unknown and other-owned IDs both return null. */
  // Distinguishing these misses would disclose that another owner's conversation exists.
  get(required: { readonly id: string }, optional?: Record<string, never>): Promise<ChatConversation | null>;
  create(input: CreateChatConversationInput, optional?: Record<string, never>): Promise<ChatConversation>;
  /** A generated title must not overwrite a manual title. Default source: manual. */
  // Persist title provenance and enforce this in the adapter, so hosts cannot accidentally let
  // an automatic title replace an operator's rename.
  rename(
    required: { readonly id: string; readonly title: string },
    optional?: { readonly source?: ChatTitleSource },
  ): Promise<ChatConversation | null>;
  setPinned(required: { readonly id: string; readonly pinned: boolean }, optional?: Record<string, never>): Promise<ChatConversation | null>;
  updateConversation(required: { readonly id: string; readonly title?: string; readonly pinned?: boolean }, optional?: { readonly source?: ChatTitleSource }): Promise<ChatConversation | null>;
  touch(required: { readonly id: string }, optional?: { readonly expiresAt?: number }): Promise<void>;
  /** Cascades messages; unknown/other-owned IDs are no-ops. */
  delete(required: { readonly id: string }, optional?: Record<string, never>): Promise<void>;
  /** Compatibility read in stored order; unauthorized returns []. `false` omits event columns;
   * `user` keeps input receipts/folders without reading prior assistant payloads. */
  messages(required: ChatMessagePageInput, optional?: { readonly includeEvents?: boolean | "user" }): Promise<ChatMessage[]>;
  /** Optional indexed compatibility read; unknown and other-owned rows both return null. */
  message?(required: ChatMessagePageInput & { readonly messageId: string }, optional?: Record<string, never>): Promise<ChatMessage | null>;
  /** Bounded tail in stored order. A missing exclusive `before` anchor returns null. */
  pastMessages?(required: ChatMessagePageInput, optional?: { readonly before?: string; readonly limit?: number }): Promise<ChatPastMessagePage | null>;
  /** Cheap owner-scoped history validator; reads metadata, never message/event payloads. */
  messagesVersion?(required: ChatMessagePageInput, optional?: Record<string, never>): Promise<string | null>;
  /** JSON response chunks, preserving stored event JSON instead of serializing event object trees.
   * The optional ordering policy sees message metadata and receipt-derived folders, without events. */
  messagesJson?(required: ChatMessagePageInput, optional?: {
    readonly orderMessages?: (messages: ChatMessage[]) => ChatMessage[];
  }): Promise<AsyncIterable<string>>;
  /** Idempotent update by message ID within its original conversation; unauthorized: null. */
  appendMessage(
    required: { readonly conversationId: string; readonly message: ChatMessage },
    optional?: Record<string, never>,
  ): Promise<ChatMessage | null>;
  pageConversations(required: Record<string, never>, optional?: ChatPageOptions): Promise<ChatPage<ChatConversation>>;
  pageMessages(
    input: ChatMessagePageInput,
    options?: ChatPageOptions,
  ): Promise<ChatPage<ChatMessage>>;
  readonly search?: ChatSearchCapability;
}

/** Eight-method compatibility subset plus optional bounded history; old hosts/fakes still fit. */
export type ChatHistoryStore = Pick<
  ChatStore,
  | 'list' | 'get' | 'create' | 'rename' | 'touch' | 'delete'
  | 'messages' | 'message' | 'messagesJson' | 'messagesVersion' | 'appendMessage' | 'history' | 'pastMessages'
>;

/** Internal persistence projections. Model-facing tools redact and cap these before returning. */
export interface ChatHistoryReader {
  /** Owner-scoped history, newest first; nextCursor continues after the last returned conversation. */
  list(required: Record<string, never>, optional?: { query?: string; limit?: number; cursor?: string | null }): Promise<ListPage<ChatConversation & { firstUserLine: string }>>;
  read(required: { chatId: string }, optional?: { fromPosition?: number; limit?: number; includeToolEvents?: boolean }): Promise<{ messages: readonly (ChatMessage & { position: number })[]; hasMore: boolean }>;
}

/** Authority for cross-owner retention must never reach ordinary request handlers. */
export interface ChatHistoryMaintenance {
  /** Delete at most limit conversations; default 500, integer 1..500. */
  sweepExpired(required: { readonly now: number }, optional?: { readonly limit?: number }): Promise<number>;
}

export type ChatStoreErrorCode =
  | 'invalid-input'
  | 'invalid-cursor'
  | 'conflict'
  | 'unavailable';
