import { describe, expect, it } from 'vitest';

import type { ChatMessage } from '../../../../core/index.js';
import {
  appendQueuedTurn,
  defaultChatPaneSelection,
  describeChatPaneSendBlocker,
  describeTypedAnswerNotice,
  findAwaitedTypedAnswerId,
  findChatPaneSendBlocker,
  findMidRunMessageRunId,
  isChatPaneApiModeConfigured,
  isChatPaneFileDropEnabled,
  isChatPaneQueueableBlocker,
  orderChatPaneAgents,
  resolveChatPaneSelection,
  chatPaneSendBlockerNeedsNotice,
  describeAttachmentError,
} from '../rules.js';
import { resolveChatPaneReadiness } from '../readiness.js';
import type { ChatPaneSendability, ChatPaneSendBlocker } from '../rules.js';
import type { ByokRuntimeSummary, ChatPaneAgent, ChatPaneAgentSelection } from '../types.js';
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

const agents: ChatPaneAgent[] = [
  {
    id: 'codex',
    name: 'Codex CLI',
    available: true,
    models: [
      { id: 'default', label: 'Default model' },
      { id: 'gpt-5.6-terra', label: 'GPT-5.6-Terra' },
    ],
    reasoningOptions: [
      { id: 'default', label: 'Default' },
      { id: 'high', label: 'High' },
    ],
  },
  {
    id: 'claude',
    name: 'Claude Code',
    available: true,
    models: [{ id: 'claude-sonnet-5', label: 'Claude Sonnet 5' }],
  },
  {
    id: 'missing',
    name: 'Missing Agent',
    available: false,
  },
];

describe('chat-pane selection rules', () => {
  const claudeCatalog = {
    models: [
      { id: 'opus', label: 'Opus', identityKind: 'alias' as const },
      { id: 'sonnet', label: 'Sonnet', identityKind: 'alias' as const },
      { id: 'claude-opus-5-5', label: 'Opus 5.5' },
      { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
    ],
    defaultSelectionId: 'opus[1m]',
    source: 'rpc' as const, freshness: 'fresh' as const, coverage: 'account' as const,
    fetchedAt: '2026-10-17T00:00:00.000Z', expiresAt: '2026-10-17T00:15:00.000Z', launchFingerprint: 'fixture',
  };
  const claude: ChatPaneAgent = {
    id: 'claude', name: 'Claude Code', available: true,
    models: claudeCatalog.models, modelCatalog: claudeCatalog,
    defaultModelResolution: { status: 'unresolved', selectionId: 'opus[1m]', reason: 'The configured selection has no concrete model evidence.' },
  };

  it('keeps model selection empty until an opted-in agent gets an explicit choice', () => {
    const agent = { ...claude, requireExplicitModelChoice: true };
    const initial = resolveChatPaneSelection({ agents: [agent], requested: { agentId: agent.id } });
    expect(initial.model).toBeUndefined();
    const readiness = resolveChatPaneReadiness({ agent, selection: initial });
    expect(readiness.reason).toBe('model-unresolved');
    expect(describeChatPaneSendBlocker("model-unresolved")).toBe('Choose a model to send.');

    const chosen = resolveChatPaneSelection({
      agents: [agent], requested: { agentId: agent.id, model: 'claude-sonnet-5-5' },
    });
    expect(chosen.model).toBe('claude-sonnet-5-5');
    expect(resolveChatPaneReadiness({ agent, selection: chosen }).status).toBe('ready');

    const defaulted = {
      ...agent, defaultModelResolution: {
        status: 'resolved' as const, id: 'claude-opus-5-5', source: 'rpc',
        resolvedAt: claudeCatalog.fetchedAt, launchFingerprint: claudeCatalog.launchFingerprint,
      },
    };
    expect(defaultChatPaneSelection({ agent: defaulted }).model).toBe('claude-opus-5-5');
  });

  it.each<ChatPaneAgentSelection>([
    { agentId: 'claude' },
    { agentId: 'claude', model: 'retired-model' },
  ])('resolves an off-list native default to a sendable model for selection %j', (requested) => {
    const selection = resolveChatPaneSelection({ agents: [claude], requested });
    expect(defaultChatPaneSelection({ agent: claude })).toEqual({ agentId: 'claude', model: 'claude-opus-5-5' });
    expect(selection).toEqual({ agentId: 'claude', model: 'claude-opus-5-5' });
    expect(findChatPaneSendBlocker({
      selectedAgent: claude, model: selection.model!, isStreaming: false, activeUploadCount: 0,
      workingDirectoryPending: false, workingDirectoryInvalid: false, workingDirectoryError: null,
    })).toBeNull();
  });

  // The codex fixture is a legacy inventory that still advertises a "Default" effort: that entry
  // is no longer offered, so with no declared default the first real level is preselected.
  it('ignores synthetic defaults and chooses a concrete entry for legacy inventories', () => {
    expect(defaultChatPaneSelection({ agent: agents[0]! })).toEqual({
      agentId: 'codex',
      model: 'gpt-5.6-terra',
      reasoning: 'high',
    });
    expect(defaultChatPaneSelection({ agent: agents[1]! })).toEqual({
      agentId: 'claude',
      model: 'claude-sonnet-5',
    });
    expect(defaultChatPaneSelection({ agent: {
      id: 'reasoning-only',
      name: 'Reasoning only',
      reasoningOptions: [{ id: 'high', label: 'High' }],
    } })).toEqual({
      agentId: 'reasoning-only',
      reasoning: 'high',
    });
  });

  it('resolves an absent or unavailable selection to the first available agent', () => {
    expect(resolveChatPaneSelection({ agents: agents, requested: { agentId: '' } })).toEqual({
      agentId: 'codex',
      model: 'gpt-5.6-terra',
      reasoning: 'high',
    });
    expect(resolveChatPaneSelection({ agents: agents, requested: { agentId: 'missing' } })).toEqual({
      agentId: 'codex',
      model: 'gpt-5.6-terra',
      reasoning: 'high',
    });
    expect(resolveChatPaneSelection({ agents: [], requested: { agentId: 'codex' } })).toEqual({ agentId: '' });
  });

  it('preserves valid explicit model/reasoning choices for an available agent', () => {
    expect(resolveChatPaneSelection({ agents: agents, requested: {
      agentId: 'codex',
      model: 'gpt-5.6-terra',
      reasoning: 'high',
    } })).toEqual({
      agentId: 'codex',
      model: 'gpt-5.6-terra',
      reasoning: 'high',
    });
  });

  it('rejects stale catalog values unless custom models are explicitly supported', () => {
    expect(resolveChatPaneSelection({ agents: agents, requested: {
      agentId: 'codex',
      model: 'forged-model',
      reasoning: 'forged-reasoning',
    } })).toEqual({
      agentId: 'codex',
      model: 'gpt-5.6-terra',
      reasoning: 'high',
    });
    expect(resolveChatPaneSelection({ agents: [
      {
        id: 'custom',
        name: 'Custom runtime',
        supportsCustomModel: true,
        models: [{ id: 'default', label: 'Default' }],
      },
    ], requested: {
      agentId: 'custom',
      model: 'host/custom-model',
      reasoning: 'forged',
    } })).toEqual({
      agentId: 'custom',
      model: 'host/custom-model',
    });
  });

  it('orders available agents first and then sorts names', () => {
    expect(orderChatPaneAgents({ agents: agents }).map((agent) => agent.id)).toEqual([
      'claude',
      'codex',
      'missing',
    ]);
  });

  it('allows sending once every readiness input clears', () => {
    const ready: ChatPaneSendability = {
      selectedAgent: { available: true },
      isStreaming: false,
      activeUploadCount: 0,
      workingDirectoryPending: false,
      workingDirectoryInvalid: false,
      workingDirectoryError: null,
    };
    expect(findChatPaneSendBlocker(ready)).toBeNull();
  });

  it('blocks a send to a selected agent that has gone unavailable, distinct from none selected', () => {
    const ready: ChatPaneSendability = {
      selectedAgent: { available: true },
      isStreaming: false,
      activeUploadCount: 0,
      workingDirectoryPending: false,
      workingDirectoryInvalid: false,
      workingDirectoryError: null,
    };
    expect(findChatPaneSendBlocker({ ...ready, selectedAgent: undefined }))
      .toBe('no-agent-selected');
    expect(findChatPaneSendBlocker({ ...ready, selectedAgent: { available: false } }))
      .toBe('agent-unavailable');
  });

  it('reports the first applicable blocker in priority order when several inputs are unready', () => {
    const ready: ChatPaneSendability = {
      selectedAgent: { available: true },
      isStreaming: false,
      activeUploadCount: 0,
      workingDirectoryPending: false,
      workingDirectoryInvalid: false,
      workingDirectoryError: null,
    };
    expect(findChatPaneSendBlocker({
      ...ready,
      isStreaming: true,
      activeUploadCount: 1,
      workingDirectoryInvalid: true,
    })).toBe('streaming');
    expect(findChatPaneSendBlocker({ ...ready, activeUploadCount: 2, workingDirectoryInvalid: true }))
      .toBe('uploads-pending');
    expect(findChatPaneSendBlocker({ ...ready, workingDirectoryPending: true, workingDirectoryInvalid: true }))
      .toBe('working-directory-pending');
    expect(findChatPaneSendBlocker({ ...ready, workingDirectoryInvalid: true }))
      .toBe('working-directory-invalid');
    expect(findChatPaneSendBlocker({ ...ready, workingDirectoryError: new Error('disk unavailable') }))
      .toBe('working-directory-error');
  });

  describe('isChatPaneFileDropEnabled', () => {
    const open = { canUpload: true, disabled: false, unavailable: false, uploading: false };

    it('accepts drops whenever an uploader exists and nothing blocks attaching (a running run does not)', () => {
      expect(isChatPaneFileDropEnabled(open)).toBe(true);
    });

    it('refuses drops with no uploader, a disabled or agent-less pane, or an upload in progress', () => {
      expect(isChatPaneFileDropEnabled({ ...open, canUpload: false })).toBe(false);
      expect(isChatPaneFileDropEnabled({ ...open, disabled: true })).toBe(false);
      expect(isChatPaneFileDropEnabled({ ...open, unavailable: true })).toBe(false);
      expect(isChatPaneFileDropEnabled({ ...open, uploading: true })).toBe(false);
    });
  });

  describe('isChatPaneApiModeConfigured', () => {
    const byokRuntime: ByokRuntimeSummary = { providerLabel: 'Google Gemini', model: 'gemini-2.5-flash-lite' };

    it('is true only once mode, availability, and a chosen model all line up', () => {
      expect(isChatPaneApiModeConfigured({
        executionMode: 'api',
        apiModeAvailable: true,
        byokRuntime,
      })).toBe(true);
    });

    it('is false while a CLI is the active mode, even with a configured BYOK credential', () => {
      expect(isChatPaneApiModeConfigured({
        executionMode: 'local',
        apiModeAvailable: true,
        byokRuntime,
      })).toBe(false);
    });

    it('is false when API mode is not selectable at all', () => {
      expect(isChatPaneApiModeConfigured({
        executionMode: 'api',
        apiModeAvailable: false,
        byokRuntime,
      })).toBe(false);
    });

    it('is false without a chosen model — matching or blank both mean nothing to send to', () => {
      expect(isChatPaneApiModeConfigured({
        executionMode: 'api',
        apiModeAvailable: true,
        byokRuntime: undefined,
      })).toBe(false);
      expect(isChatPaneApiModeConfigured({
        executionMode: 'api',
        apiModeAvailable: true,
        byokRuntime: { providerLabel: 'Google Gemini', model: '   ' },
      })).toBe(false);
    });
  });

  describe('findChatPaneSendBlocker: BYOK/API bypass of the CLI-selection blocker', () => {
    const ready: ChatPaneSendability = {
      selectedAgent: undefined,
      isStreaming: false,
      activeUploadCount: 0,
      workingDirectoryPending: false,
      workingDirectoryInvalid: false,
      workingDirectoryError: null,
    };

    it('lets a configured BYOK turn send with zero agents on PATH', () => {
      // Reproduces the owner-reported bug: a Docker host with no agent CLIs installed could never
      // use a genuinely working BYOK setup, because the pane gated purely on CLI selection.
      expect(findChatPaneSendBlocker({ ...ready, apiModeConfigured: true })).toBeNull();
    });

    it('still blocks local-CLI mode with zero agents on PATH — no regression', () => {
      expect(findChatPaneSendBlocker({ ...ready, apiModeConfigured: false }))
        .toBe('no-agent-selected');
      // `apiModeConfigured` omitted entirely (the pre-existing shape every other test in this file
      // uses) must behave identically to explicit `false`.
      expect(findChatPaneSendBlocker(ready)).toBe('no-agent-selected');
    });
  });

  describe('isChatPaneQueueableBlocker', () => {
    it('is true only for the streaming blocker', () => {
      expect(isChatPaneQueueableBlocker({ blocker: 'streaming' })).toBe(true);
    });

    it('is false for null (nothing to queue behind) and every other named blocker', () => {
      const otherBlockers: readonly ChatPaneSendBlocker[] = [
        'no-agent-selected',
        'agent-unavailable',
        'uploads-pending',
        'working-directory-pending',
        'working-directory-invalid',
        'working-directory-error',
      ];
      expect(isChatPaneQueueableBlocker({ blocker: null })).toBe(false);
      for (const blocker of otherBlockers) {
        expect(isChatPaneQueueableBlocker({ blocker: blocker })).toBe(false);
      }
    });
  });
});

describe('findAwaitedTypedAnswerId event ownership', () => {
  const toolName = 'assistant_ask_choice';
  const surface: AgentEvent = { kind: 'ext', name: 'mcp-ui', data: { uri: 'ui://ask/1' } };
  const askCall: AgentEvent = { kind: 'tool_use', id: 'call-1', name: toolName, input: {} };
  const confirmCall: AgentEvent = { kind: 'tool_use', id: 'call-2', name: 'content_post_delete', input: {} };
  const assistant = (events: AgentEvent[]): ChatMessage => ({ id: 'a1', role: 'assistant', content: '', runStatus: 'running', events });
  const user: ChatMessage = { id: 'u1', role: 'user', content: 'hi' };

  it('is true while a surface raised inside a tool call is still waiting on that call', () => {
    expect(findAwaitedTypedAnswerId({ messages: [user, assistant([askCall, surface])], toolName })).toBe('call-1');
  });

  it('is false once the call that raised the surface has returned (answered or expired)', () => {
    const result: AgentEvent = { kind: 'tool_result', toolUseId: 'call-1', content: 'expired', isError: false };
    expect(findAwaitedTypedAnswerId({ messages: [user, assistant([askCall, surface, result])], toolName })).toBeNull();
  });

  it('attributes the surface to the NEWEST open call, so an older call returning does not settle it', () => {
    const older: AgentEvent = { kind: 'tool_use', id: 'call-0', name: 'content_post_search', input: {} };
    const olderResult: AgentEvent = { kind: 'tool_result', toolUseId: 'call-0', content: '[]', isError: false };
    expect(findAwaitedTypedAnswerId({ messages: [assistant([older, askCall, surface, olderResult])], toolName })).toBe('call-1');
  });

  it('ignores a surface that arrived outside any tool call, and a call that raised no surface', () => {
    expect(findAwaitedTypedAnswerId({ messages: [assistant([surface])], toolName })).toBeNull();
    expect(findAwaitedTypedAnswerId({ messages: [assistant([askCall])], toolName })).toBeNull();
  });

  it('reads only the newest message, and only when the assistant wrote it', () => {
    expect(findAwaitedTypedAnswerId({ messages: [assistant([askCall, surface]), user], toolName })).toBeNull();
    expect(findAwaitedTypedAnswerId({ messages: [{ id: 'a2', role: 'assistant', content: 'no events' }], toolName })).toBeNull();
    expect(findAwaitedTypedAnswerId({ messages: [], toolName })).toBeNull();
  });

  it('is false for a card raised by any OTHER tool — a delete confirm, an approval — so typing there is a next turn', () => {
    expect(findAwaitedTypedAnswerId({ messages: [assistant([confirmCall, surface])], toolName })).toBeNull();
    const a2ui: AgentEvent = { kind: 'ext', name: 'a2ui', data: {} };
    expect(findAwaitedTypedAnswerId({ messages: [assistant([confirmCall, a2ui])], toolName })).toBeNull();
  });

  it('is false when the newest open call owning the surface is another tool, even with the question tool still open', () => {
    expect(findAwaitedTypedAnswerId({ messages: [assistant([askCall, confirmCall, surface])], toolName })).toBeNull();
  });

  it('counts a call as the question tool when ANY tool_use for its id names it (vendor wrapper plus canonical row, either order)', () => {
    const wrapper: AgentEvent = { kind: 'tool_use', id: 'call-1', name: 'mcp__jini__execute_delegated_tool', input: { toolId: toolName } };
    expect(findAwaitedTypedAnswerId({ messages: [assistant([wrapper, askCall, surface])], toolName })).toBe('call-1');
    expect(findAwaitedTypedAnswerId({ messages: [assistant([askCall, wrapper, surface])], toolName })).toBe('call-1');
  });
});

describe('findAwaitedTypedAnswerId', () => {
  const toolName = 'assistant_ask_choice';
  const surface: AgentEvent = { kind: 'ext', name: 'mcp-ui', data: { uri: 'ui://ask/1' } };
  const ask = (id: string): AgentEvent => ({ kind: 'tool_use', id, name: toolName, input: {} });
  const assistant = (events: AgentEvent[]): ChatMessage => ({ id: 'a1', role: 'assistant', content: '', runStatus: 'running', events });

  it('names the waiting question while its run is active', () => {
    expect(findAwaitedTypedAnswerId({ messages: [assistant([ask('call-1'), surface])], toolName })).toBe('call-1');
  });

  it.each(['succeeded', 'failed', 'canceled'] as const)('closes unanswered questions on a %s run', (runStatus) => {
    expect(findAwaitedTypedAnswerId({ messages: [{ ...assistant([ask('call-1'), surface]), runStatus }], toolName })).toBeNull();
  });

  it('finds nothing to await on a running assistant turn that has streamed no events yet', () => {
    const justStarted: ChatMessage = { id: 'a1', role: 'assistant', content: '', runStatus: 'running' };
    expect(findAwaitedTypedAnswerId({ messages: [justStarted], toolName })).toBeNull();
  });

  it('requires an active run and ignores a question superseded by a later turn', () => {
    const unknownRun: ChatMessage = { id: 'unknown', role: 'assistant', content: '', events: [ask('call-1'), surface] };
    expect(findAwaitedTypedAnswerId({ messages: [unknownRun], toolName })).toBeNull();
    expect(findAwaitedTypedAnswerId({ messages: [assistant([ask('call-1'), surface]), { id: 'next', role: 'user', content: 'next turn' }], toolName })).toBeNull();
  });

  it('closes on an accepted answer receipt before tool_result, even if the CLI repeats the call', () => {
    const receipt: AgentEvent = { kind: 'ext', name: 'user_message', data: { id: 'answer:call-1', text: 'Declined', toolUseId: 'call-1' } };
    expect(findAwaitedTypedAnswerId({ messages: [assistant([ask('call-1'), surface, receipt, ask('call-1'), surface])], toolName })).toBeNull();
    expect(findAwaitedTypedAnswerId({ messages: [assistant([ask('call-1'), surface, receipt, ask('call-2'), surface])], toolName })).toBe('call-2');
  });

  it('names the newest of two waiting questions, and null once nothing waits', () => {
    expect(findAwaitedTypedAnswerId({ messages: [assistant([ask('call-1'), surface, ask('call-2'), surface])], toolName })).toBe('call-2');
    const closed: AgentEvent = { kind: 'tool_result', toolUseId: 'call-1', content: 'expired', isError: false };
    expect(findAwaitedTypedAnswerId({ messages: [assistant([ask('call-1'), surface, closed])], toolName })).toBeNull();
  });
});

describe('findMidRunMessageRunId', () => {
  const running: ChatMessage[] = [
    { id: 'u1', role: 'user', content: 'go' },
    { id: 'a1', role: 'assistant', content: '', runId: 'run-1' },
  ];

  it('names the streaming run when the newest message is its assistant turn and nothing is attached', () => {
    expect(findMidRunMessageRunId({ blocker: 'streaming', messages: running })).toBe('run-1');
  });

  it('keeps attachments eligible for live delivery, and requires a streaming assistant run', () => {
    expect(findMidRunMessageRunId({ blocker: null, messages: running })).toBeNull();
    expect(findMidRunMessageRunId({ blocker: 'uploads-pending', messages: running })).toBeNull();
    expect(findMidRunMessageRunId({ blocker: 'streaming', messages: running })).toBe('run-1');
    expect(findMidRunMessageRunId({ blocker: 'streaming', messages: running.slice(0, 1) })).toBeNull();
    expect(findMidRunMessageRunId({
      blocker: 'streaming', messages: [{ id: 'a1', role: 'assistant', content: '' }],
    })).toBeNull();
  });
});

describe('describeTypedAnswerNotice', () => {
  it('names a typed-answer delivery failure', () => {
    expect(describeTypedAnswerNotice({ notice: 'failed' })).toBe(
      'Your answer could not be delivered. Try sending it again.',
    );
  });
});

describe('appendQueuedTurn — a second message behind the same run joins the queued turn', () => {
  it('returns the message itself when nothing is queued', () => {
    const next = { text: 'b', secretRedacted: false, count: 0 };
    expect(appendQueuedTurn({ queued: null, next })).toBe(next);
  });

  it('appends rather than replaces, keeping either message\'s redaction signal', () => {
    expect(appendQueuedTurn({
      queued: { text: 'a [token removed]', secretRedacted: true, count: 1 },
      next: { text: 'b', secretRedacted: false, count: 0 },
    })).toEqual({ text: 'a [token removed]\n\nb', secretRedacted: true, count: 1 });
  });

  it('keeps the redaction signal when only the newer message was redacted', () => {
    expect(appendQueuedTurn({
      queued: { text: 'a', secretRedacted: false, count: 0 },
      next: { text: 'b [token removed]', secretRedacted: true, count: 2 },
    })).toEqual({ text: 'a\n\nb [token removed]', secretRedacted: true, count: 2 });
  });
});

describe('findChatPaneSendBlocker: model resolution', () => {
  const modelCatalog: NonNullable<ChatPaneAgent['modelCatalog']> = {
    source: 'cli',
    freshness: 'fresh',
    fetchedAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2026-01-02T00:00:00.000Z',
    coverage: 'account',
    launchFingerprint: 'fingerprint',
  };
  const ready: ChatPaneSendability = {
    selectedAgent: { available: true, modelCatalog },
    model: 'gpt-5.6-terra',
    isStreaming: false,
    activeUploadCount: 0,
    workingDirectoryPending: false,
    workingDirectoryInvalid: false,
    workingDirectoryError: null,
  };
  const { model: _model, ...noModel } = ready;

  it('allows a catalog agent with a concrete model', () => {
    expect(findChatPaneSendBlocker(ready)).toBeNull();
  });

  it('blocks a catalog agent with no model chosen', () => {
    expect(findChatPaneSendBlocker({ ...noModel })).toBe('model-unresolved');
  });

  it('blocks a catalog agent whose model is only an alias', () => {
    expect(findChatPaneSendBlocker({ ...ready, model: 'default' })).toBe('model-unresolved');
  });

  it('blocks an agent that refuses concrete model selection even with a concrete model', () => {
    expect(findChatPaneSendBlocker({
      ...ready,
      selectedAgent: { available: true, supportsConcreteModelSelection: false },
    })).toBe('model-unresolved');
  });

  it('does not require a model from an agent without a catalog', () => {
    expect(findChatPaneSendBlocker({ ...noModel, selectedAgent: { available: true } }))
      .toBeNull();
  });

  it('skips model resolution once API mode is configured', () => {
    expect(findChatPaneSendBlocker({ ...noModel, apiModeConfigured: true })).toBeNull();
  });

  it('reports a model problem ahead of streaming', () => {
    expect(findChatPaneSendBlocker({ ...noModel, isStreaming: true })).toBe('model-unresolved');
  });

  it('still reports an unavailable selected agent when API mode is configured', () => {
    expect(findChatPaneSendBlocker({
      ...ready,
      selectedAgent: { available: false },
      apiModeConfigured: true,
    })).toBe('agent-unavailable');
  });
});

describe('describeChatPaneSendBlocker', () => {
  it('explains each blocker in its own words', () => {
    const blockers: ChatPaneSendBlocker[] = [
      'no-agent-selected',
      'agent-unavailable',
      'model-unresolved',
      'streaming',
      'uploads-pending',
      'working-directory-pending',
      'working-directory-invalid',
      'working-directory-error',
    ];
    expect(blockers.map(describeChatPaneSendBlocker)).toEqual([
      'Choose an agent to send.',
      "The selected agent isn't available.",
      'Choose a model to send.',
      'A reply is still running. Stop it first.',
      'Attachment still uploading.',
      'Still checking the working directory.',
      "The working directory isn't valid.",
      "Couldn't read the working directory.",
    ]);

  });
});

describe('chatPaneSendBlockerNeedsNotice', () => {
  it('shows a notice for blockers with no banner of their own, never twice', () => {
    const wanted: Array<ChatPaneSendBlocker | null> = ['no-agent-selected', 'agent-unavailable', 'model-unresolved', 'uploads-pending'];
    const skipped: Array<ChatPaneSendBlocker | null> = [null, 'streaming', 'working-directory-pending', 'working-directory-invalid', 'working-directory-error'];
    expect(wanted.map((blocker) => chatPaneSendBlockerNeedsNotice({ blocker }))).toEqual([true, true, true, true]);
    expect(skipped.map((blocker) => chatPaneSendBlockerNeedsNotice({ blocker }))).toEqual([false, false, false, false, false]);
  });
});

describe('describeAttachmentError', () => {
  it('says what failed and what to do, with the redacted reason as pasteable details', () => {
    const error = new Error('upload to /api/attachments failed with sk-abcdefghijklmnopqrstuvwxyz123456');
    const { summary, details } = describeAttachmentError({ error });
    expect(summary).toBe('Attachment upload failed. The file was not attached. Choose it again to retry.');
    expect(details).toContain('/api/attachments failed');
    expect(details).not.toContain('sk-abcdefghijklmnop');
  });

  it('caps long details so the notice stays short', () => {
    expect(describeAttachmentError({ error: new Error('x'.repeat(900)) }).details.length).toBeLessThanOrEqual(301);
  });
});

describe('model-specific reasoning selection', () => {
  const high = { id: 'high', label: 'High' };
  const low = { id: 'low', label: 'Low' };
  const agent: ChatPaneAgent = { id: 'codex', name: 'Codex',
    models: [{ id: 'gpt-a', label: 'A', reasoning: [high] }, { id: 'gpt-b', label: 'B', reasoning: [low] },
      { id: 'gpt-empty', label: 'Empty', reasoning: [] }],
    reasoningOptions: [{ id: 'default', label: 'Default' }, low, high],
  };
  it('maps a saved Default to a real level, keeps model-supported choices and drops unsupported explicit effort', () => {
    for (const reasoning of ['default', 'high']) {
      expect(resolveChatPaneSelection({ agents: [agent], requested: { agentId: agent.id, model: 'gpt-a', reasoning } })).toEqual({ agentId: agent.id, model: 'gpt-a', reasoning: 'high' });
    }
    expect(resolveChatPaneSelection({ agents: [agent], requested: { agentId: agent.id, model: 'gpt-b', reasoning: 'high' } })).toEqual({ agentId: agent.id, model: 'gpt-b', reasoning: 'low' });
  });
  it.each(['default', 'max', 'ultra', 'turbo', '', undefined])('preselects the declared default level for the saved effort %j', reasoning => {
    const declared: ChatPaneAgent = { id: 'codex', name: 'Codex', defaultReasoning: 'medium',
      models: [{ id: 'gpt-a', label: 'A' }, { id: 'gpt-b', label: 'B', defaultReasoning: 'xhigh' }],
      reasoningOptions: [{ id: 'default', label: 'Default' }, low, { id: 'medium', label: 'Medium' }, high, { id: 'xhigh', label: 'XHigh' }, { id: 'max', label: 'Max' }] };
    const requested = { agentId: declared.id, ...(reasoning === undefined ? {} : { reasoning }) };
    expect(resolveChatPaneSelection({ agents: [declared], requested: { ...requested, model: 'gpt-a' } })).toEqual({ agentId: declared.id, model: 'gpt-a', reasoning: 'medium' });
    expect(resolveChatPaneSelection({ agents: [declared], requested: { ...requested, model: 'gpt-b' } })).toEqual({ agentId: declared.id, model: 'gpt-b', reasoning: 'xhigh' });
    expect(defaultChatPaneSelection({ agent: declared })).toEqual({ agentId: declared.id, model: 'gpt-a', reasoning: 'medium' });
  });
  it('chooses a model-supported fallback when no Default is advertised', () => {
    const noDefault = { ...agent, reasoningOptions: [high, low] };
    expect(resolveChatPaneSelection({ agents: [noDefault], requested: { agentId: agent.id, model: 'gpt-b', reasoning: 'high' } })).toEqual({ agentId: agent.id, model: 'gpt-b', reasoning: 'low' });
    expect(resolveChatPaneSelection({ agents: [noDefault], requested: { agentId: agent.id, model: 'gpt-empty', reasoning: 'high' } })).toEqual({ agentId: agent.id, model: 'gpt-empty' });
  });
  it('does not create separate reasoning for a suffix runtime', () => {
    expect(defaultChatPaneSelection({ agent: { ...agent, reasoningInModelId: { levels: [high] } } })).toEqual({ agentId: agent.id, model: 'gpt-a' });
  });
});

it.each(['opencode', 'opencode-acp'])('keeps %s on Default when only paid hints exist', id => {
  const agent = { id, name: id, available: true, models: [{ id: 'provider/paid', label: 'Paid' }] };
  expect(resolveChatPaneSelection({ agents: [agent], requested: { agentId: id } }).model).toBeUndefined();
});

it('keeps an automatic OpenCode offer sendable and distinguishes a missing explicit choice', () => {
  const id = 'opencode';
  const agent: ChatPaneAgent = { id, name: id, available: true, models: [{ id: 'opencode/x-free', label: 'X' }],
    defaultModelResolution: { status: 'resolved', id: 'opencode/x-free', source: 'cli', resolvedAt: '', launchFingerprint: 'test' } };
  const selection = defaultChatPaneSelection({ agent });
  expect(selection.model).toBeUndefined();
  expect(resolveChatPaneReadiness({ agent, selection }).status).toBe('ready');
  const picked = { agentId: id, model: 'opencode/beam-free' };
  expect(resolveChatPaneSelection({ agents: [agent], requested: picked })).toEqual(picked);
});
