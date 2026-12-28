/**
 * Shared vocabulary for independently classified agent-tool catalogs.
 *
 * `deletes-durable-state` is a distinct member rather than a flavor of `mutates-durable-state`, and
 * the distinction is load-bearing rather than cosmetic. Wiring gates compare the two
 * classifications for EQUALITY, so the strength of the check is exactly the resolution of the
 * vocabulary: folding a delete into `mutates-durable-state` would let a tool that removes content
 * from every read path carry the same declared risk as one that edits a title, and
 * the wiring gate would have nothing to object to. A separate member means a delete tool
 * whose declaration drifts toward the milder classification fails the build.
 *
 * Narrower domain-owned unions remain assignable to this shared vocabulary. Domains may tighten
 * their own catalogs without loosening the classification required by the wiring gate.
 */
import type { JsonValue } from './primitives/json.js';

export type AgentToolSideEffect =
  | "none"
  | "mutates-durable-state"
  | "deletes-durable-state"
  | "mints-token"
  | "spends-money";

export type AgentToolActorClassRule = "confirmer-must-equal-own-delegatedBy" | "user-only" | "none";

/** Structural catalog contract. Domains may require inputSchema or tighten their own metadata. */
export interface AgentToolDefinition {
  readonly metadata?: import('./tool-metadata-types.js').ToolMetadata;
  name: string;
  /** Short discovery text shown in search hits. */
  purpose?: string;
  description: string;
  sideEffects: AgentToolSideEffect;
  authorization: { permission: string; orPermission?: string };
  actorClassRule?: AgentToolActorClassRule;
  inputSchema?: Readonly<Record<string, unknown>>;
  inputExample?: Readonly<Record<string, JsonValue>>;
  usageNotes?: string;
  outputSchema?: Readonly<Record<string, unknown>>;
}

/** A trusted server-side maximum, bound to the provider's quote and deadline. */
export interface ToolSpendQuote {
  readonly quoteId: string;
  readonly maxChargeMicros: number;
  readonly currency: string;
  readonly expiresAt: number;
  readonly payee?: string;
}

export interface ToolSpendRequest {
  readonly toolId: string;
  readonly quote?: ToolSpendQuote;
  readonly payee?: string;
  readonly summary: string;
}

export type ToolSpendDecision =
  | { decision: 'auto-approved' | 'approved'; spendId: string }
  | { decision: 'declined' | 'cap-reached'; spendId: string; code: string; message: string };

export type ToolSpendApproval = (request: ToolSpendRequest & {
  readonly signal: AbortSignal;
  readonly summary: string;
  readonly runId: string;
  readonly routineId?: string;
  readonly creatorId?: string;
  readonly tenant?: string | null;
}) => Promise<boolean>;

/** Run-owned payment gate. The executor supplies the existing confirmation transport as a fallback. */
export interface ToolSpendGate {
  request(input: ToolSpendRequest, options?: { approve?: ToolSpendApproval; signal?: AbortSignal }): Promise<ToolSpendDecision>;
  settle(input: { spendId: string; amountMicros: number }): Promise<void>;
  release(input: { spendId: string }): Promise<void>;
}

/** One tool execution, as compared with an approval a person gave before the run started. */
export interface ToolActionCall {
  readonly executionId: string;
  readonly toolId: string;
  readonly input: unknown;
}

/** Run-owned record of the exact tool calls a person approved up front. It never covers a payment. */
export interface ToolActionGate {
  /** True when this execution is one of the approved calls; claiming uses that approval up. */
  claim(call: ToolActionCall): boolean;
}

/** Payment terms and accounting callbacks for the authorized tool implementation. */
export interface ToolSpendAuthorization {
  /** Set for a `spendApprovalConfirms` tool when a person just approved this payment on a card. */
  readonly approvedByPerson?: true;
  readonly quote?: ToolSpendQuote;
  settle(amountMicros: number): Promise<void>;
  release(): Promise<void>;
}
