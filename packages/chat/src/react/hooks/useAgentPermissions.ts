import { useCallback, useEffect, useRef, useState } from 'react';
import type { NativeCapabilities, NativeToolPolicyInput } from '@jini-ai/core/contracts/agents';
import { errorMessageOf } from '@jini-ai/core/primitives';
import { sanitizeUntrustedText } from '@jini-ai/core/text';

import type { ChatPermissionsPort } from '../components/ChatSettingsDialog.hooks.js';

type SavedAgentPermissions = Readonly<Partial<NativeCapabilities>>;

/** The host supplies its runtime's switch definitions and launch policy together. */
export interface AgentPermissionsPolicy {
  readonly AGENT_PERMISSION_SWITCHES: readonly {
    key: keyof NativeCapabilities;
    label: string;
    description: string;
  }[];
  grantedAgentCapabilities(required: { saved?: SavedAgentPermissions | undefined }): NativeCapabilities;
  changeAgentPermissions(required: {
    saved?: SavedAgentPermissions | undefined; enabled: boolean; key?: string | undefined;
  }): NativeCapabilities;
  agentPermissionRunOptions(required: {
    agentId?: string | undefined; saved?: SavedAgentPermissions | undefined;
  }): NativeToolPolicyInput;
}

/** Where the host keeps the switches. Create it once (module scope or `useMemo`): a new object reloads. */
export interface AgentPermissionsStore {
  load(): Promise<SavedAgentPermissions>;
  save(required: { capabilities: NativeCapabilities }): Promise<void>;
  /** Call `listener` when the setting changes elsewhere; returns the unsubscribe. */
  subscribe?(listener: () => void): () => void;
}

export interface UseAgentPermissionsOptions {
  /** The selected CLI, so the preflight policy matches the run. */
  agentId?: string | undefined;
  t?: ((key: string) => string) | undefined;
  /** False shows the switches read-only, for someone who may not change them. */
  canEdit?: boolean | undefined;
  /** Set when the current engine has no CLI permissions (a hosted model); no switches are shown. */
  unavailableReason?: string | undefined;
  onMoreSettings?: (() => void) | undefined;
}

export type AgentPermissionsController = ChatPermissionsPort & {
  /** For the chat pane's preflight. Absent until the saved switches are read. */
  nativeToolPolicy: NativeToolPolicyInput | undefined;
  onMoreSettings: (() => void) | undefined;
};

type Failure = { message: string; reason: string };

const failureOf = (message: string, cause: unknown): Failure =>
  ({ message, reason: sanitizeUntrustedText({ text: errorMessageOf({ error: cause }) }) });

/** Load, reload and save the stored switches. A reply from before the latest request is dropped. */
function useStoredAgentPermissions(store: AgentPermissionsStore, { available }: { available: boolean }) {
  const [saved, setSaved] = useState<SavedAgentPermissions>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const latest = useRef(0);
  const saving = useRef(false);
  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const next = await store.load();
      if (request === latest.current) { setSaved(next); setFailure(null); }
    } catch (cause) {
      if (request === latest.current) setFailure(failureOf('Could not load Agent permissions: {reason}', cause));
    }
  }, [store]);
  useEffect(() => {
    setSaved(undefined);
    // Unavailable permissions have nothing to read or watch.
    if (!available) return undefined;
    void load();
    const unsubscribe = store.subscribe?.(() => { if (!saving.current) void load(); });
    return () => { latest.current += 1; unsubscribe?.(); };
  }, [store, load, available]);
  const save = useCallback(async (capabilities: NativeCapabilities) => {
    if (saving.current) return;
    saving.current = true;
    const request = ++latest.current;
    setBusy(true);
    setFailure(null);
    try {
      await store.save({ capabilities });
      if (request === latest.current) setSaved(capabilities);
    } catch (cause) {
      if (request === latest.current) setFailure(failureOf('Could not save Agent permissions: {reason}', cause));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }, [store]);
  const retry = useCallback(async () => {
    if (available && !saving.current) await load();
  }, [available, load]);
  return { saved, busy, failure, save, retry };
}

/**
 * The whole Agent permissions (Full CLI access) connection over a host's store: the port for
 * `ChatSettingsDialog` and the pane's `nativeToolPolicy`. Switches nobody changed are on. While the
 * store is unread, every switch shows off and cannot be changed. The run itself is decided by the
 * server with `agentPermissionRunOptions` from the same stored value.
 */
export function useAgentPermissions({ store, policy }: { store: AgentPermissionsStore; policy: AgentPermissionsPolicy },
  { agentId, t = key => key, canEdit = true, unavailableReason, onMoreSettings }: UseAgentPermissionsOptions = {},
): AgentPermissionsController {
  const { saved, busy, failure, save, retry } = useStoredAgentPermissions(store, { available: unavailableReason === undefined });
  if (unavailableReason !== undefined) {
    return { enabled: false, canEdit: false, unavailableReason, capabilities: [], onChange: () => undefined,
      nativeToolPolicy: undefined, onMoreSettings };
  }
  const loaded = saved !== undefined;
  const error = failure ? t(failure.message).replace('{reason}', () => failure.reason) : null;
  const granted = policy.grantedAgentCapabilities({ saved });
  const capabilities = policy.AGENT_PERMISSION_SWITCHES.map(({ key, label, description }) =>
    ({ key, label: t(label), description: t(description), enabled: loaded && granted[key] }));
  return {
    enabled: capabilities.every(item => item.enabled), canEdit: canEdit && loaded, busy, error, capabilities, retry,
    onChange: ({ key, enabled }) => {
      if (canEdit && loaded) void save(policy.changeAgentPermissions({ saved, enabled, key }));
    },
    nativeToolPolicy: loaded ? policy.agentPermissionRunOptions({ agentId, saved }) : undefined,
    onMoreSettings,
  };
}
