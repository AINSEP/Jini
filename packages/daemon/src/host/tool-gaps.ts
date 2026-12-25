import { defineTool, type Principal, type ToolRegistry } from '@jini-ai/core';
import { orFallback } from '@jini-ai/core/errors/idioms';
import { recordFailureReference, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { createToolGapCollector, decodeToolGapEntry } from '../core/tool-gaps.js';
import type { RunLifecycle, Unsubscribe } from '../run-lifecycle.js';
import type { ConversationStorePort } from './conversation-store.js';
import { assistantHostError, type AssistantHostRequired, type Pad } from './ports.js';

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
    descriptor: defineTool({
      id: 'tool_gaps_list',
      purpose: 'List recorded tasks where the assistant could not find a suitable tool.',
      description: [
        'List recorded tasks where the assistant could not find a suitable tool.',
        'Use when: The owner wants to see missing tools or understand why an assistant fell back to another way of working.',
        "Don't use when: You need to find a tool you can call now. Use search_tools.",
        'Arguments: No arguments are required.',
        'Returns: Recorded tool gap and fallback entries.',
        'Side effects: Reads the owner’s tool audit without changing it.',
        'Fails when: The caller is not the owner or the audit cannot be read.',
      ].join('\n'),
      usageNotes: description,
      metadata: { title: 'Review missing assistant tools', search: {
        keywords: 'audit tool gaps missing unavailable fallback capability assistant history review tools bash shell file direct edit write',
        queries: [
          'Show where the assistant was missing a tool.',
          'Review recent tasks that needed a fallback.',
          'Which tools did the assistant need but not have?',
        ],
      } },
      readOnly: true,
      inputExample: {},
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    }),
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
  { location, identity, lifecycle, conversations, reporter, redact, onEnd, catalogNamesRequireEvidence }: {
    location: GapLocation;
    identity: Identity;
    lifecycle: RunLifecycle;
    conversations: Pick<GapStore, 'appendToolGap'>;
    reporter: ErrorReporter;
    redact: (required: { text: string }, optional?: Pad) => string;
    onEnd: () => void;
    catalogNamesRequireEvidence?: boolean | undefined;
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
  }, { ...(catalogNamesRequireEvidence ? { catalogNamesRequireEvidence } : {}), onError: error => { reporter.record({ error, step: 'Write tool-gap audit', operation: 'assistant-host.audit' }); } });
  let stopped = false;
  let unsubscribe: Unsubscribe | undefined;
  const stopSubscription = (stop: Unsubscribe): void => {
    void orFallback({ work: stop, step: 'Unsubscribe tool-gap audit', fallback: undefined },
      { observe: failure => { recordFailureReference({ ...failure, operation: 'assistant-host.audit' }, { reporter }); } });
  };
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
        throw assistantHostError({ message: `Tool-gap subscription refused (${result.kind}).` });
      }
      if (stopped) stopSubscription(result.unsubscribe);
      else unsubscribe = result.unsubscribe;
    },
    stop: (_required, _optional = {}) => {
      stopped = true;
      // Clear first so a broken or reentrant teardown cannot run twice.
      const stop = unsubscribe;
      unsubscribe = undefined;
      if (stop) stopSubscription(stop);
    },
    flush: (_required, _optional = {}) => gaps.flush(),
  };
}
