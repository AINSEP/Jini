import { ReplyContext, ScreenSettings } from "../../../components/ReplyScreen.js";
import { useChatPaneTransport } from '../hooks/useChatPaneTransport.hooks.js';
import type { ChatTransport } from '../../../../core/transport.js';
import { useContext, useEffect, useRef, type ReactNode } from 'react';
import { useAgentHandle } from '@jini-ai/ui';

import { appendComposerDiscovery } from '../../../components/composer-discovery.js';
import { useT } from '../../../hooks/context.js';
import type { ComposerSlots } from '../../../slots.js';
import { definedProps } from '../../../util/defined-props.js';
import type {
  ChatPaneAgent,
  ChatPaneProps,
  ChatPaneRuntimeAccess,
} from '../types.js';
import { isChatPaneApiModeConfigured, isChatPaneFileDropEnabled } from '../rules.js';
import { useChatPane, type UseChatPaneResult } from '../hooks/useChatPane.hooks.js';
import { useChatPaneAgentControl } from '../hooks/useChatPaneAgentControl.hooks.js';
import { useChatPaneComposerPlaceholder } from '../hooks/useChatPaneComposerPlaceholder.hooks.js';
import { useChatPaneSurface } from '../hooks/useChatPaneSurface.hooks.js';
import { useMissingControlWarning } from '../hooks/useMissingControlWarning.hooks.js';
import {
  useChatPaneFileDrop,
} from '../hooks/useChatPaneFileDrop.hooks.js';
import {
  useChatPaneRuntimeInventory,
  type UseChatPaneRuntimeInventoryResult,
} from '../hooks/useChatPaneRuntimeInventory.hooks.js';
import { AgentRuntimePicker } from './AgentRuntimePicker.js';
import { ChatPaneLayout } from './ChatPaneLayout.js';

const EMPTY_AGENTS: NonNullable<ChatPaneProps['agents']> = [];

/** What the view needs after collapsing the four `runtimeAccess === undefined ? host : inventory`
 * ternaries into a single branch. */
export interface ChatPaneRuntimeView {
  agents: readonly ChatPaneAgent[];
  scanningAgents: boolean;
  /** No successful inventory answer yet and the last attempt failed — see
   *  `UseChatPaneRuntimeInventoryResult.connectingAgents`. Always `false` for injected agents. */
  connectingAgents: boolean;
  daemonOnline: boolean;
  /** The model catalog never settled — see `UseChatPaneRuntimeInventoryResult.catalogStalled`. */
  catalogStalled: boolean;
  rescanAgents: (() => void) | undefined;
}

function resolveRuntimeAccessView(
  runtimeAccess: ChatPaneRuntimeAccess | undefined,
  injectedAgents: readonly ChatPaneAgent[],
  scanningAgents: boolean,
  daemonOnline: boolean,
  onRescanAgents: (() => void) | undefined,
  inventory: UseChatPaneRuntimeInventoryResult,
): ChatPaneRuntimeView {
  if (runtimeAccess === undefined) {
    return { agents: injectedAgents, scanningAgents, connectingAgents: false, daemonOnline, catalogStalled: false, rescanAgents: onRescanAgents };
  }
  return {
    agents: inventory.agents,
    scanningAgents: inventory.scanningAgents,
    connectingAgents: inventory.connectingAgents,
    daemonOnline: inventory.daemonOnline,
    catalogStalled: inventory.catalogStalled,
    rescanAgents: () => void inventory.rescanAgents(),
  };
}

/** Every prop `ChatPane` defaults, and its default — applied only where the caller left the prop
 * `undefined`, exactly like the destructuring defaults this replaced. */
type ChatPaneDefaultedProp =
  | 'agents' | 'runtimeStatusPollMs' | 'variant' | 'scanningAgents' | 'daemonOnline' | 'executionMode'
  | 'apiModeAvailable' | 'suggestions' | 'workingDirectoryControlPlacement' | 'toolCallDisplay'
  | 'showUsageLine' | 'showThinking' | 'agentPluginsMode' | 'disabled' | 'runtimePickerPlacement';

export type ResolvedChatPaneProps = ChatPaneProps & Required<Pick<ChatPaneProps, ChatPaneDefaultedProp>>;

const EMPTY_SUGGESTIONS: readonly string[] = [];

const CHAT_PANE_DEFAULTS: Required<Pick<ChatPaneProps, ChatPaneDefaultedProp>> = {
  agents: EMPTY_AGENTS,
  runtimeStatusPollMs: 60_000,
  variant: 'workspace',
  scanningAgents: false,
  daemonOnline: true,
  executionMode: 'local',
  apiModeAvailable: false,
  suggestions: EMPTY_SUGGESTIONS,
  workingDirectoryControlPlacement: 'below',
  toolCallDisplay: 'show',
  showUsageLine: true,
  showThinking: false,
  agentPluginsMode: 'auto',
  disabled: false,
  runtimePickerPlacement: 'up',
};

function applyChatPaneDefaults(props: ChatPaneProps): ResolvedChatPaneProps {
  const resolved: ResolvedChatPaneProps = { ...props, ...CHAT_PANE_DEFAULTS };
  for (const key of Object.keys(CHAT_PANE_DEFAULTS) as ChatPaneDefaultedProp[]) {
    if (props[key] !== undefined) Object.assign(resolved, { [key]: props[key] });
  }
  return resolved;
}

function resolveAgentControlOptions({ agentControl, reporter }: Pick<ChatPaneProps, 'agentControl' | 'reporter'>) {
  return definedProps({ source: {
    enabled: agentControl?.enabled,
    bridgeAccess: agentControl?.bridgeAccess,
    webmcp: agentControl?.webmcp,
    reporter,
  } });
}

export function useComposerHandlePublisher(
  { pane }: { pane: UseChatPaneResult },
  { composerHandle }: { composerHandle?: ChatPaneProps['composerHandle'] },
): void {
  // Mirrors `Composer.tsx`'s own `draftRef`: `composerHandle.insertText` (below) is called from
  // OUTSIDE any render, so it cannot close over `pane.composer.draft` directly — that would freeze
  // it at whatever the draft was on the render that captured it. Reassigned unconditionally every
  // render, same as its counterpart.
  const composerDraftRef = useRef(pane.composer.draft);
  composerDraftRef.current = pane.composer.draft;
  // Same reason: `stopRun` must see the run that is live when it is called.
  const conversationRef = useRef(pane.conversation);
  conversationRef.current = pane.conversation;
  useEffect(() => {
    if (!composerHandle) return undefined;
    const appended = (text: string) => appendComposerDiscovery({ draft: composerDraftRef.current, insertText: text });
    composerHandle.current = {
      addFolders: pane.composer.addFolders,
      insertText: (text) => pane.composer.setDraft(appended(text)),
      insertDictation: (text) => pane.composer.typeDraft ? pane.composer.typeDraft(appended(text), { source: 'dictation' }) : pane.composer.setDraft(appended(text)),
      // `cancel` marks an idle conversation canceled too, hence the guard the Stop button gets by
      // only showing while streaming.
      stopRun: () => { if (conversationRef.current.isStreaming) conversationRef.current.cancel(); },
    };
    return () => {
      composerHandle.current = null;
    };
    // `pane.composer` is a fresh object every render `useComposer` produces (see its own `useMemo`
    // deps), so depending on it here just means this effect re-publishes a new (equally correct)
    // closure on every render rather than genuinely skipping renders — cheap, and it keeps
    // `pane.composer.setDraft` from ever going stale if that reference ever changes.
  }, [composerHandle, pane.composer]);
}

/** `composerSlots`'s type excludes both `leadingAccessories` and `footerAccessories` (see
 * `ChatPaneProps.composerSlots`'s doc), so the two explicit keys below are never overwriting a
 * caller-supplied value — they are the ONLY source for both. */
function buildChatPaneSlots(
  { surfaceSlots, embed, renderRuntimePicker }: {
    surfaceSlots: ReturnType<typeof useChatPaneSurface>['composerSlots'];
    embed: boolean;
    renderRuntimePicker: () => ReactNode;
  },
  { leadingAccessory }: { leadingAccessory?: ReactNode },
): ComposerSlots {
  return definedProps({ source: {
    ...surfaceSlots,
    leadingAccessories: embed ? undefined : leadingAccessory,
    footerAccessories: embed ? undefined : renderRuntimePicker(),
  } });
}

function buildChatPaneArguments({ p, transport, runtimeView, apiModeConfigured }: {
  p: ResolvedChatPaneProps; transport: ChatTransport; runtimeView: ChatPaneRuntimeView; apiModeConfigured: boolean;
}, _optional = {}) {
  return definedProps({ source: {
    transport,
    disabled: p.disabled,
    useQueuedMessagesHook: p.useQueuedMessagesHook,
    report: p.report,
    reporter: p.reporter,
    agents: runtimeView.agents,
    agentsLoading: runtimeView.scanningAgents,
    initialMessages: p.initialMessages,
    hydrateInitialMessages: p.hydrateInitialMessages,
    openingDraft: p.openingDraft,
    conversationLoading: p.conversationLoading,
    refreshSignal: p.refreshSignal,
    conversationId: p.conversationId,
    initialSelection: p.initialSelection,
    selection: p.selection,
    onSelectionChange: p.onSelectionChange,
    runContext: p.runContext,
    initialDraft: p.initialDraft,
    draftStorage: p.draftStorage,
    composerHistoryScope: p.composerHistoryScope,
    composerHistoryStorage: p.composerHistoryStorage,
    queueStorage: p.queueStorage,
    queueMemory: p.queueMemory,
    composerHistoryCap: p.composerHistoryCap,
    validateAttachments: p.validateAttachments,
    uploadAttachments: p.uploadAttachments,
    onActivityChange: p.onActivityChange,
    onReadinessChange: p.onReadinessChange,
    resolveRetryContext: p.resolveRetryContext,
    onMessagesChange: p.onMessagesChange,
    subscribeToSurfaces: p.subscribeToSurfaces,
    redactUserText: p.redactUserText,
    onSecretRedacted: p.onSecretRedacted,
    workingDirectory: p.workingDirectory,
    initialWorkingDirectory: p.initialWorkingDirectory,
    onChangeWorkingDirectory: p.onChangeWorkingDirectory,
    workingDirectoryAccess: p.workingDirectoryAccess,
    apiModeConfigured,
    deliverTypedAnswer: p.deliverTypedAnswer,
    deliverMidRunMessage: p.deliverMidRunMessage,
  } });
}

/** Nothing usable is selected and no configured BYOK turn can stand in (split out of `ChatPane` for its complexity budget). */
function isChatPaneUnavailable({ selectedAgent, apiModeConfigured }: { selectedAgent: unknown; apiModeConfigured: boolean }, _optional: Record<string, never> = {}): boolean {
  return selectedAgent === undefined && !apiModeConfigured;
}

function resolveControlWarning({ props, useControlWarningHook = useMissingControlWarning }: {
  props: ChatPaneProps;
  useControlWarningHook: typeof useMissingControlWarning | undefined;
}): { useControlWarningHook: typeof useMissingControlWarning; input: Parameters<typeof useMissingControlWarning>[0] } {
  return { useControlWarningHook, input: { props } };
}

function resolvePaneFileDrop({ p, surface, unavailable, pane, useFileDropHook = useChatPaneFileDrop }: {
  p: ResolvedChatPaneProps;
  surface: ReturnType<typeof useChatPaneSurface>;
  unavailable: boolean;
  pane: UseChatPaneResult;
  useFileDropHook: typeof useChatPaneFileDrop | undefined;
}): { useFileDropHook: typeof useChatPaneFileDrop; input: Parameters<typeof useChatPaneFileDrop>[0] } {
  return {
    useFileDropHook,
    input: { enabled: isChatPaneFileDropEnabled({ canUpload: surface.uploadAttachments !== undefined,
      disabled: p.disabled, unavailable, uploading: pane.isUploadingAttachments }), onFiles: pane.addAttachments, report: p.report },
  };
}

/**
 * Renders the self-contained chat-pane composition, including runtime and
 * working-directory orchestration owned by `@jini-ai/chat-react`.
 *
 * @complexity Time/space: O(n) in rendered messages, agents, and suggestions.
 * @overallScore 100/100
 */
export function ChatPane({ useAgentHandleHook = useAgentHandle, useTHook = useT, useChatPaneSurfaceHook = useChatPaneSurface,
  useChatPaneComposerPlaceholderHook = useChatPaneComposerPlaceholder, useChatPaneRuntimeInventoryHook = useChatPaneRuntimeInventory,
  useChatPaneTransportHook = useChatPaneTransport, useChatPaneHook = useChatPane, useComposerHandlePublisherHook = useComposerHandlePublisher,
  useChatPaneAgentControlHook = useChatPaneAgentControl, useMissingControlWarningHook, useChatPaneFileDropHook,
  useChatPaneControlsHeightHook, useChatPaneSuggestionHook, useChatPaneNewTabLinksHook, useChatPaneTranscriptPropsHook, ...props }: ChatPaneProps) {
  const controlWarning = resolveControlWarning({ props, useControlWarningHook: useMissingControlWarningHook });
  controlWarning.useControlWarningHook(controlWarning.input);
  const p = applyChatPaneDefaults(props);
  const shared = useContext(ScreenSettings);
  const screens = p.screens ?? shared;
  const transport = useChatPaneTransportHook(p);
  const base = useAgentHandleHook({ agentHandle: p.agentHandle });
  const t = useTHook();
  const surface = useChatPaneSurfaceHook({ variant: p.variant, composerSlots: p.composerSlots,
    workingDirectoryControlPlacement: p.workingDirectoryControlPlacement, uploadAttachments: p.uploadAttachments });
  const composerPlaceholder = useChatPaneComposerPlaceholderHook({ placeholder: p.placeholder, placeholders: p.placeholders });
  const inventory = useChatPaneRuntimeInventoryHook(definedProps({ source: { access: p.runtimeAccess, initialAgents: p.agents, pollIntervalMs: p.runtimeStatusPollMs } }));
  const runtimeView = resolveRuntimeAccessView(p.runtimeAccess, p.agents, p.scanningAgents, p.daemonOnline, p.onRescanAgents, inventory);
  // Computed once and threaded into both `useChatPane` (so `sendBlocker` agrees) and this
  // component's own `unavailable` below (so the status banner and composer agree) — see
  // `isChatPaneApiModeConfigured` for why API mode alone isn't enough.
  const apiModeConfigured = isChatPaneApiModeConfigured({ executionMode: p.executionMode, apiModeAvailable: p.apiModeAvailable, byokRuntime: p.byokRuntime });
  const pane = useChatPaneHook(buildChatPaneArguments({ p, transport, runtimeView, apiModeConfigured }));
  useComposerHandlePublisherHook({ pane }, definedProps({ source: { composerHandle: p.composerHandle } }));
  // No `runContext` here on purpose: agent-driven sends go through `pane.sendPrompt`, which builds
  // the context from the SAME `runContext` already handed to `useChatPane` above. A second copy
  // would be a second source of truth that could silently drift from the composer's.
  useChatPaneAgentControlHook({ pane: pane }, resolveAgentControlOptions(p));
  // Selection resolution only returns available agents, so absence normally means nothing usable
  // is selected — except a configured BYOK turn (`apiModeConfigured`, computed above), which calls
  // the provider directly over HTTP and never touches the CLI inventory.
  const unavailable = isChatPaneUnavailable({ selectedAgent: pane.selectedAgent, apiModeConfigured });
  const fileDropSetup = resolvePaneFileDrop({ p, surface, unavailable, pane, useFileDropHook: useChatPaneFileDropHook });
  const fileDrop = fileDropSetup.useFileDropHook(fileDropSetup.input);
  const slots = buildChatPaneSlots({ surfaceSlots: surface.composerSlots, embed: surface.embed, renderRuntimePicker: () => (
    <AgentRuntimePicker agentHandle={base ? `${base}-runtime` : false} agents={runtimeView.agents} value={pane.selection}
      onChange={pane.setSelection} {...definedProps({ source: { onRescan: runtimeView.rescanAgents } })}
      scanning={runtimeView.scanningAgents} daemonOnline={runtimeView.daemonOnline} placement={p.runtimePickerPlacement}
      executionMode={p.executionMode} apiModeAvailable={p.apiModeAvailable} {...definedProps({ source: {
        onExecutionModeChange: p.onExecutionModeChange, onConfigureApi: p.onConfigureApi, byokRuntime: p.byokRuntime, onByokModelChange: p.onByokModelChange,
        onByokReasoningChange: p.onByokReasoningChange, nativeToolPolicy: p.nativeToolPolicy,
        popoverContainer: p.runtimePopoverContainer, modelMenuFooter: p.runtimeModelMenuFooter, effortMenuFooter: p.runtimeEffortMenuFooter,
      } })} />
  ) }, { leadingAccessory: p.leadingAccessory });
  return <ReplyContext.Provider value={screens && { ...screens, send: pane.sendPrompt }}><ChatPaneLayout p={p} pane={pane} surface={surface} runtimeView={runtimeView} base={base} unavailable={unavailable}
    fileDrop={fileDrop} inventory={inventory} t={t} slots={slots} composerPlaceholder={composerPlaceholder}
    {...definedProps({ source: { useChatPaneControlsHeightHook, useChatPaneSuggestionHook, useChatPaneNewTabLinksHook, useChatPaneTranscriptPropsHook } })} /></ReplyContext.Provider>;
}
