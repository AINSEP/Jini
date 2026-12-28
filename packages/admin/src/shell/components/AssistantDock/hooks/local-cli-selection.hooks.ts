import { useCallback, useEffect, useRef, useState } from "react";
import type { AdminKitChat, ChatPaneAgent, ChatPaneAgentSelection } from "../../../../react/kit.js";
import type { ExecutionConfig } from "@jini-ai/core/contracts/execution";

import { isSelectionNormalizationEcho } from "../local-cli-selection-echo.js";
import type { ExecutionWrite, useExecutionConfig } from "./execution-config.hooks.js";

type LocalCliPickerState = {
  localCliSelectionRef: React.MutableRefObject<ChatPaneAgentSelection>;
  touchedRef: React.MutableRefObject<boolean>;
  pendingWrite: React.MutableRefObject<Promise<ExecutionConfig["localCli"]> | null>;
  syncedSelection: React.MutableRefObject<string | null>;
  normalizationRef: React.MutableRefObject<{ key: string | null; selection: ChatPaneAgentSelection } | null>;
  persistRef: React.MutableRefObject<Parameters<typeof useExecutionConfig>[0]["persistWrite"]>;
  setLocalCliSelection: React.Dispatch<React.SetStateAction<ChatPaneAgentSelection>>;
  localCliRef: React.MutableRefObject<ExecutionConfig["localCli"]>;
};

/** Clicking another CLI's row reports that CLI's DEFAULT model and effort (or the bare id while its
 *  catalog is pending). Saving that would overwrite the pick remembered for it, so a switch that
 *  names nothing but the CLI takes the remembered one. A switch naming its own values keeps them. */
function withRememberedPick({ current, incoming, localCli, agents, resolveChatPaneSelection }:
  Parameters<typeof isSelectionNormalizationEcho>[0] & { localCli: ExecutionConfig["localCli"] },
  _options: Record<string, never> = {},
): ChatPaneAgentSelection {
  const { agentId } = incoming;
  if (agentId === current.agentId) return incoming;
  const model = localCli.modelByAgentId?.[agentId];
  const reasoning = localCli.reasoningByAgentId?.[agentId];
  if (!model && !reasoning) return incoming;
  if (!namesOnlyAgent({ incoming, agents, resolveChatPaneSelection })) return incoming;
  return restoredSelection({ incoming, model, reasoning });
}

function namesOnlyAgent({ incoming, agents, resolveChatPaneSelection }:
  Pick<Parameters<typeof isSelectionNormalizationEcho>[0], "incoming" | "agents" | "resolveChatPaneSelection">,
  _options: Record<string, never> = {},
): boolean {
  if (!incoming.model && !incoming.reasoning) return true;
  // Compared raw: resolving `incoming` too would turn an unlisted explicit model into the default.
  const defaults = agents?.length ? resolveChatPaneSelection({ agents, requested: { agentId: incoming.agentId } }) : undefined;
  return incoming.model === defaults?.model && incoming.reasoning === defaults?.reasoning;
}

function restoredSelection(
  { incoming, model, reasoning }: { incoming: ChatPaneAgentSelection; model: string | undefined; reasoning: string | undefined },
  _options: Record<string, never> = {},
): ChatPaneAgentSelection {
  // The default effort belongs to the default model, so it does not travel with a remembered one.
  const restored = { model: model ?? incoming.model, reasoning: reasoning ?? (model ? undefined : incoming.reasoning) };
  return { agentId: incoming.agentId, ...(restored.model ? { model: restored.model } : {}), ...(restored.reasoning ? { reasoning: restored.reasoning } : {}) };
}

/** Serialize ledger writes so a rollback never restores a pick that failed to save. */
function queueLocalCliWrite({ write, state, savedSelection, setExecutionConfig }: {
  write: ExecutionWrite;
  state: LocalCliPickerState;
  savedSelection: (config: ExecutionConfig) => ChatPaneAgentSelection;
  setExecutionConfig: React.Dispatch<React.SetStateAction<ExecutionConfig>>;
}): void {
  const { pendingWrite, persistRef, touchedRef, setLocalCliSelection, localCliSelectionRef } = state;
  function finish(saved: boolean, previous: ExecutionConfig) {
    const committed = saved ? write.next.localCli : previous.localCli;
    // An older save's completion cannot unlock a newer, unsaved pick.
    if (pendingWrite.current === pending) {
      pendingWrite.current = null;
      touchedRef.current = false;
      if (!saved) {
        const restored = savedSelection(previous);
        localCliSelectionRef.current = restored;
        setLocalCliSelection(restored);
        // An unrelated mode or credential change can land during the save.
        setExecutionConfig(current => ({ ...current, localCli: committed }));
      }
    }
    return committed;
  }

  const persist = (localCli: ExecutionConfig["localCli"]) => {
    const previous = { ...write.previous, localCli };
    return persistRef.current({ write: { previous, next: write.next } })
      .then(saved => finish(saved, previous), () => finish(false, previous));
  };
  const older = pendingWrite.current;
  const pending = older ? older.then(persist) : persist(write.previous.localCli);
  pendingWrite.current = pending;
}

function applyLocalCliPickerChange(
  { selection, state, savedSelection, setExecutionConfig, readAgentsSnapshot, resolveChatPaneSelection, withSelection, applyChange }: {
    selection: ChatPaneAgentSelection;
    state: LocalCliPickerState;
    savedSelection: (config: ExecutionConfig) => ChatPaneAgentSelection;
    readAgentsSnapshot: Parameters<typeof useLocalCliSelection>[0]["readAgentsSnapshot"];
    resolveChatPaneSelection: AdminKitChat["resolveChatPaneSelection"];
    withSelection: Parameters<typeof useLocalCliSelection>[0]["withSelection"];
    applyChange: Parameters<typeof useExecutionConfig>[0]["applyChange"];
    setExecutionConfig: React.Dispatch<React.SetStateAction<ExecutionConfig>>;
  },
  _options: Record<string, never> = {},
): void {
  const { localCliSelectionRef, touchedRef, syncedSelection, normalizationRef, setLocalCliSelection } = state;
  // `ChatPane` echoing its own default-model fill-in on mount: show it, but it is not a pick —
  // saving it re-wrote the ledger on every page load, and marking `touchedRef` blocked hydration.
  if (isSelectionNormalizationEcho({ current: localCliSelectionRef.current, incoming: selection, agents: readAgentsSnapshot(), resolveChatPaneSelection })) {
    normalizationRef.current = { key: syncedSelection.current, selection };
    localCliSelectionRef.current = selection;
    setLocalCliSelection(selection);
    return;
  }
  normalizationRef.current = null;
  const picked = withRememberedPick({
    current: localCliSelectionRef.current, incoming: selection, localCli: state.localCliRef.current, agents: readAgentsSnapshot(), resolveChatPaneSelection,
  });
  localCliSelectionRef.current = picked;
  setLocalCliSelection(picked);
  const write = applyChange({ setExecutionConfig, change: (previous) => withSelection({ previous, selection: picked }) });
  if (write) {
    touchedRef.current = true;
    queueLocalCliWrite({ write, state, savedSelection, setExecutionConfig });
  }
}

export interface UseLocalCliSelection {
  /** The Local CLI picker's current agent+model choice — fully controlled, fed straight into
   *  `<ChatPane selection={...}>` (see {@link AssistantDock}'s JSX). */
  localCliSelection: ChatPaneAgentSelection;
  handleLocalCliSelectionChange: (selection: ChatPaneAgentSelection) => void;
  /** Selection at dispatch time, including a pending local pick.
   * The previous picker read the saved selection at dispatch time, preserving a pending/failed local pick.
   * A pending choice stays visible during the write. A failure now restores the last saved choice. */
  readLocalCliSelectionForSend?: (config: ExecutionConfig) => ChatPaneAgentSelection;
}

/**
 * Owns the Local CLI picker's agent, model and reasoning as a fully controlled `ChatPane` selection,
 * persisted through the same ADR-028 `saveExecutionConfig` chokepoint `useByokRuntime`'s
 * `handleByokModelChange` already uses — so a pick here survives a reload the same way BYOK's
 * model and the mode switch already do (`executionConfig.localCli.agentId`/`.modelByAgentId`/
 * `.reasoningByAgentId`,
 * `execution-settings.ts`'s `loadExecutionConfig`/`selectedLocalCliModel` — real, persisted state
 * that nothing read the run-start path from until this hook existed, 2026-08-05).
 *
 * Split out of `AssistantDock` for the same reason `useByokRuntime` is: the synchronization and
 * write-back paths are directly assertable via `renderHook`, without mounting a full dock or a
 * real `ChatPane`.
 *
 * `ChatPane` accepts `selection`/`onSelectionChange` as a genuinely controlled pair (confirmed in
 * `@jini-ai/chat`'s `useChatPane.hooks.ts`: `requestedSelection = options.selection ?? internalSelection`,
 * and its `setSelection`/`AgentRuntimePicker`-driven change handler always calls
 * `options.onSelectionChange` even when controlled) — chosen over the dock's previously-hardcoded
 * `initialSelection` prop because that prop is read exactly once, inside `useChatPane`'s own
 * `useState` initializer, at `ChatPane`'s first mount. The ledger load is an async GET
 * (`loadExecutionConfig`'s `api.getSettingsEffective` call) that resolves AFTER that first
 * render — a value hydrated from it into `initialSelection` would arrive too late to ever take
 * effect without a synthetic remount. A fully controlled `selection` has no such one-shot window:
 * it is read on every render, so the transition from the hardcoded default to the hydrated value
 * flows straight through like any other prop update.
 *
 * @param input.executionConfig - The live execution config; only `.localCli` is read.
 * @param input.setExecutionConfig - The setter {@link useExecutionConfig} returns, so a pick made
 *   here writes back through the same state (and the same `localWriteRef` race guard)
 *   `useByokRuntime` already shares it with.
 * @param input.configLoaded - {@link UseExecutionConfig.configLoaded} — gates initial hydration
 *   until the first ledger GET settles. Later reads synchronize unless a local save is pending.
 * @returns `localCliSelection` (the controlled value) and `handleLocalCliSelectionChange`
 *   (`ChatPane`'s `onSelectionChange`).
 * @example
 * const { localCliSelection, handleLocalCliSelectionChange } =
 *   useLocalCliSelection({ executionConfig, setExecutionConfig, configLoaded });
 */
export function useLocalCliSelection(
  { executionConfig, setExecutionConfig, configLoaded, initialSelection, readAgentsSnapshot, resolveChatPaneSelection, readSavedSelection, withSelection, applyChange, persistWrite }: {
    executionConfig: ExecutionConfig;
    setExecutionConfig: React.Dispatch<React.SetStateAction<ExecutionConfig>>;
    configLoaded: boolean;
    initialSelection: ChatPaneAgentSelection;
    readAgentsSnapshot: () => readonly ChatPaneAgent[] | undefined;
    resolveChatPaneSelection: AdminKitChat["resolveChatPaneSelection"];
    readSavedSelection: (required: { config: ExecutionConfig }, optional?: Record<string, never>) => ChatPaneAgentSelection;
    withSelection: (required: { previous: ExecutionConfig; selection: ChatPaneAgentSelection }, optional?: Record<string, never>) => ExecutionConfig;
    applyChange: Parameters<typeof useExecutionConfig>[0]["applyChange"];
    persistWrite: Parameters<typeof useExecutionConfig>[0]["persistWrite"];
  },
  _optional: Record<string, never> = {},
): UseLocalCliSelection {
  // The host may resolve only the agent before discovery. The ledger already knows its
  // model, so include it in both the displayed selection and the normalization key.
  const savedSelection = useCallback((config: ExecutionConfig) => {
    const saved = readSavedSelection({ config });
    const model = config.localCli.modelByAgentId?.[saved.agentId];
    return model && !saved.model ? { ...saved, model } : saved;
  }, [readSavedSelection]);
  const [localCliSelection, setLocalCliSelection] = useState<ChatPaneAgentSelection>(
    () => configLoaded ? savedSelection(executionConfig) : initialSelection,
  );
  /** Read-fresh mirror of `localCliSelection` for {@link isSelectionNormalizationEcho} in the
   *  change handler below, which must compare against the value `ChatPane` was actually given. */
  const localCliSelectionRef = useRef(localCliSelection);
  localCliSelectionRef.current = localCliSelection;

  /**
   * `touchedRef` stops a ledger GET from silently overwriting a selection the operator already
   * picked with their own hand: the load and a fast pick have no ordering guarantee. Previously
   * `hydratedRef` also blocked every later ledger read. Refreshes must now synchronize saved picks,
   * so only a pending save stays protected. A successful save unlocks external sync, as before.
   * The latest failed save also unlocks sync after restoring the last committed pick.
   * The promise identity now provides the guard that previously used `pickGeneration`.
   */
  const touchedRef = useRef(false);
  const pendingWrite = useRef<Promise<ExecutionConfig["localCli"]> | null>(null);
  const syncedSelection = useRef<string | null>(null);
  const normalizationRef = useRef<{ key: string | null; selection: ChatPaneAgentSelection } | null>(null);
  const persistRef = useRef(persistWrite);
  persistRef.current = persistWrite;
  const localCliRef = useRef(executionConfig.localCli);
  localCliRef.current = executionConfig.localCli;

  const readLocalCliSelectionForSend = useCallback((config: ExecutionConfig) => {
    if (touchedRef.current) return localCliSelectionRef.current;
    const saved = savedSelection(config);
    // Keep ChatPane's default-model normalization when the saved axes haven't changed. It is
    // display/runtime state, not a ledger edit (see isSelectionNormalizationEcho below).
    const normalized = normalizationRef.current;
    return normalized && JSON.stringify(saved) === normalized.key ? normalized.selection : saved;
  }, [savedSelection]);

  useEffect(() => {
    if (!configLoaded || touchedRef.current) return;
    const selection = readLocalCliSelectionForSend(executionConfig);
    syncedSelection.current = JSON.stringify(savedSelection(executionConfig));
    localCliSelectionRef.current = selection;
    setLocalCliSelection(selection);
  }, [configLoaded, executionConfig.localCli, readLocalCliSelectionForSend, savedSelection]);

  /**
   * `ChatPane`'s `onSelectionChange` — fires for an operator pick AND for `ChatPane`'s own
   * normalization of the value passed in (see {@link isSelectionNormalizationEcho}; only the pick is
   * saved). Updates the controlled value immediately, so the picker
   * reflects the pick without waiting on a round trip, and persists through the same ADR-028
   * chokepoint `handleByokModelChange` uses, so a Local CLI pick and a BYOK model pick can never
   * disagree about which write path is authoritative.
   * See {@link withLocalCliSelection} for the exact config change.
   */
  const handleLocalCliSelectionChange = useCallback((selection: ChatPaneAgentSelection) => {
    applyLocalCliPickerChange({
      selection, state: { localCliSelectionRef, touchedRef, pendingWrite, syncedSelection, normalizationRef, persistRef, setLocalCliSelection, localCliRef }, savedSelection, setExecutionConfig, readAgentsSnapshot, resolveChatPaneSelection, withSelection, applyChange,
    });
  }, [savedSelection, setExecutionConfig, readAgentsSnapshot, resolveChatPaneSelection, withSelection, applyChange]);

  return { localCliSelection, handleLocalCliSelectionChange, readLocalCliSelectionForSend };
}

