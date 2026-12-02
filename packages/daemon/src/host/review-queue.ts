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
    descriptor: { id: ports.toolId, description: 'Read pending review items, source links, unresolved owners and dates.',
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
