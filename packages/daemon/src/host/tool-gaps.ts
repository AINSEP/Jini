import type { Principal, ToolRegistry } from '@jini-ai/core';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import { createToolGapCollector, decodeToolGapEntry } from '../core/tool-gaps.js';
import type { RunLifecycle, Unsubscribe } from '../run-lifecycle.js';
import type { ConversationStorePort } from './conversation-store.js';
import { AssistantHostError, type AssistantHostRequired, type Pad } from './ports.js';

type Identity = AssistantHostRequired<unknown, unknown, unknown>['identity'];
type GapStore = Pick<ConversationStorePort<unknown>, 'appendToolGap' | 'listToolGaps'>;
type GapLocation = { runId: string; site: string; chatId: string; provider: string };

export function registerToolGapList(
  { registry, identity, conversations, description }: {
    registry: ToolRegistry; identity: { principal: Principal }; conversations: Pick<GapStore, 'listToolGaps'>; description: string;
  },
  _optional: Pad = {},
): void {
  const ownerId = identity.principal.id;
  registry.register({
    descriptor: {
      id: 'tool_gaps_list', description, readOnly: true,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    policy: { authorize: ({ principal }) => principal.id === ownerId ? 'allow' : 'deny' },
    handler: async () => ({ entries: await conversations.listToolGaps({}) }),
  });
}

export interface RunAudit {
  subscribe(required: Pad, optional?: Pad): Promise<void>;
  stop(required: Pad, optional?: Pad): void;
  flush(required: Pad, optional?: Pad): Promise<void>;
}

export function createRunAudit(
  { location, identity, lifecycle, conversations, reporter, redact, onEnd }: {
    location: GapLocation;
    identity: Identity;
    lifecycle: RunLifecycle;
    conversations: Pick<GapStore, 'appendToolGap'>;
    reporter: ErrorReporter;
    redact: (required: { text: string }, optional?: Pad) => string;
    onEnd: () => void;
  },
  _optional: Pad = {},
): RunAudit {
  const gaps = createToolGapCollector({
    ...location, workspaceId: identity.auditWorkspaceId, principalId: identity.principal.id,
    redact: text => redact({ text }),
    sink: { append: async (_event, { detail } = {}) => {
      const entry = decodeToolGapEntry({ json: detail ?? null });
      if (entry) await conversations.appendToolGap({ entry });
    } },
  }, { onError: error => { reporter.record({ error, step: 'Write tool-gap audit', operation: 'assistant-host.audit' }); } });
  let stopped = false;
  let unsubscribe: Unsubscribe | undefined;
  return {
    subscribe: async (_required, _optional = {}) => {
      const result = await lifecycle.stream({
        runId: location.runId,
        onEvent: event => {
          if (stopped) return;
          if (event.kind !== 'end') { gaps.observe({ event }); return; }
          try { gaps.observe({ event }); } finally { onEnd(); }
        },
      });
      if (result.kind !== 'ok') {
        throw new AssistantHostError({ code: 'audit-subscription', message: `Tool-gap subscription refused (${result.kind}).` });
      }
      if (stopped) result.unsubscribe();
      else unsubscribe = result.unsubscribe;
    },
    stop: (_required, _optional = {}) => {
      stopped = true;
      unsubscribe?.();
      unsubscribe = undefined;
    },
    flush: (_required, _optional = {}) => gaps.flush(),
  };
}
