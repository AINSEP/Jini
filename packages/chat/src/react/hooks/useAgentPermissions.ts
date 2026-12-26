import { useCallback, useEffect, useRef, useState } from 'react';
import type { NativeCapabilities, NativeToolPolicyInput } from '@jini-ai/core/contracts/agents';
import { formatIncidentCopy, tryRecordFailureReference, type ActionFailureReporter } from '@jini-ai/core/errors/reporter';

import type { ChatPermissionsPort } from '../components/ChatSettingsDialog.hooks.js';

type SavedAgentPermissions = Readonly<Partial<NativeCapabilities>>;

/** The host supplies the same permission policy used to configure its runs. */
export interface AgentPermissionsPolicy {
  readonly AGENT_PERMISSION_SWITCHES: readonly { key: keyof NativeCapabilities; label: string; description: string }[];
  grantedAgentCapabilities(input: { saved?: SavedAgentPermissions | undefined }): NativeCapabilities;
  changeAgentPermissions(input: { saved?: SavedAgentPermissions | undefined; enabled: boolean; key?: string | undefined }): NativeCapabilities;
  agentPermissionRunOptions(input: { agentId?: string | undefined; saved?: SavedAgentPermissions | undefined }): NativeToolPolicyInput;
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
  reporter?: ActionFailureReporter | undefined;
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

type Failure = { message: string; reference: string | undefined };

function failureOf({ message, error, reporter }: { message: string; error: unknown; reporter: ActionFailureReporter | undefined }): Failure {
  return { message, reference: tryRecordFailureReference({ error, step: message, operation: 'chat.agent-permissions' }, { reporter }) };
}

/** Load, reload and save the stored switches. A reply from before the latest request is dropped. */
function useStoredAgentPermissions(store: AgentPermissionsStore, reporter: ActionFailureReporter | undefined) {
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
      if (request === latest.current) setFailure(failureOf({ message: 'Could not load Agent permissions.', error: cause, reporter }));
    }
  }, [store, reporter]);
  useEffect(() => {
    setSaved(undefined);
    void load();
    const unsubscribe = store.subscribe?.(() => { if (!saving.current) void load(); });
    return () => { latest.current += 1; unsubscribe?.(); };
  }, [store, load]);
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
      if (request === latest.current) setFailure(failureOf({ message: 'Could not save Agent permissions.', error: cause, reporter }));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }, [store, reporter]);
  return { saved, busy, failure, save };
}

/**
 * The whole Agent permissions (Full CLI access) connection over a host's store: the port for
 * `ChatSettingsDialog` and the pane's `nativeToolPolicy`. Switches nobody changed are on. While the
 * store is unread, every switch shows off and cannot be changed. The run itself is decided by the
 * server with `agentPermissionRunOptions` from the same stored value.
 */
export function useAgentPermissions({ store, policy }: { store: AgentPermissionsStore; policy: AgentPermissionsPolicy },
  { agentId, t = key => key, reporter, canEdit = true, unavailableReason, onMoreSettings }: UseAgentPermissionsOptions = {},
): AgentPermissionsController {
  const { AGENT_PERMISSION_SWITCHES, agentPermissionRunOptions, changeAgentPermissions, grantedAgentCapabilities } = policy;
  const { saved, busy, failure, save } = useStoredAgentPermissions(store, reporter);
  if (unavailableReason !== undefined) {
    return { enabled: false, canEdit: false, unavailableReason, capabilities: [], onChange: () => undefined,
      nativeToolPolicy: undefined, onMoreSettings };
  }
  const loaded = saved !== undefined;
  const error = failure ? formatIncidentCopy({ message: t(failure.message), reference: failure.reference }) : null;
  const granted = grantedAgentCapabilities({ saved });
  const capabilities = AGENT_PERMISSION_SWITCHES.map(({ key, label, description }) =>
    ({ key, label: t(label), description: t(description), enabled: loaded && granted[key] }));
  return {
    enabled: capabilities.every(item => item.enabled), canEdit: canEdit && loaded, busy, error, capabilities,
    onChange: ({ key, enabled }) => {
      if (canEdit && loaded) void save(changeAgentPermissions({ saved, enabled, key }));
    },
    nativeToolPolicy: loaded ? agentPermissionRunOptions({ agentId, saved }) : undefined,
    onMoreSettings,
  };
}
