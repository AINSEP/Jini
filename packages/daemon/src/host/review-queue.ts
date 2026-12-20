import { ToolInputError, type Principal, type RunRef, type ToolRegistration } from '@jini-ai/core';

type Pad = Record<string, never>;
export interface PendingReviewItem {
  readonly id: string;
  readonly title: string;
  readonly owner: string | null;
  readonly dueAt: string | null;
  readonly source: { readonly id: string; readonly kind: string; readonly href: string };
}
export interface ReviewQueueContext { principal: Principal; run: RunRef }
export interface ReviewQueuePorts {
  toolId: string;
  enabled: boolean;
  authorize(required: ReviewQueueContext, optional?: Pad): Promise<boolean>;
  /** Return only pending items visible to this run and principal. This port must never mutate. */
  read(required: ReviewQueueContext & { signal: AbortSignal }, optional?: Pad): Promise<readonly PendingReviewItem[]>;
}

/** Register via tools.build; catalogFor still controls visibility and ToolExecutor still gates calls.
 * O(n) item projection plus injected reads. No approval, task creation or other write capability. */
export function buildReviewQueueTools(ports: ReviewQueuePorts, _optional: Pad = {}): readonly ToolRegistration[] {
  if (!ports.enabled) return [];
  return [{
    descriptor: {
      id: ports.toolId,
      purpose: 'List pending review items visible to the current run and principal.',
      description: `Read pending review items visible to the current run and principal, including titles, source links, owners, and due dates.
Use when: You need to inspect what items are waiting for human review, who owns them, when they are due, or where their source records live.
Don't use when: You want to approve, resolve, edit, or create review items or tasks — this tool is strictly read-only and has no write or approval capability.
Arguments: Takes no arguments; pass an empty object {}. Any unexpected property or non-object input is rejected.
Returns: { items } where each entry has { id, title, owner, dueAt, source: { id, kind, href }, state: 'pending' } (owner and dueAt may be null).
Side effects: None; read-only projection with no mutations.
Fails when: Input is not an empty object (ToolInputError), the host policy denies the call, the handler detects access was revoked before disclosure (ToolInputError), the AbortSignal is aborted, or ports.read throws.
Keywords: review queue, pending approvals, items to review. Examples: "What items are currently waiting in my review queue?" / "Show pending reviews with their owners and due dates."`,
      readOnly: true, sideEffects: 'none', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    policy: { authorize: async ({ principal, run }) => await ports.authorize({ principal, run }) ? 'allow' : 'deny' },
    handler: async ({ principal, run, signal, input }) => {
      if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length) {
        throw new ToolInputError({ message: 'Review queue accepts an empty object only.' });
      }
      const items = await ports.read({ principal, run, signal });
      signal.throwIfAborted();
      // Recheck before disclosure: access may have changed while the provider was reading.
      if (!await ports.authorize({ principal, run })) throw new ToolInputError({ message: 'Review access is no longer available.' });
      return { items: items.map(item => ({ id: item.id, title: item.title, owner: item.owner,
        dueAt: item.dueAt, source: { ...item.source }, state: 'pending' as const })) };
    },
  }];
}
