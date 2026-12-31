import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useExecutionCredential, type ExecutionCredentialEffects, type ExecutionCredentialView, type ExecutionCredentialPatch } from '@jini-ai/ui';
import { useSettingsSlice, type SettingsRefreshScope } from '@jini-ai/ui/panel-kit';
import type { ExecutionConfig } from '@jini-ai/core/contracts/execution';
import { createExecutionSettingsLedger, reconcileExecutionConfigRefresh } from '../../shell/lib/execution-settings-ledger.js';

it('retains an explicit token clear through the ledger autosave and its refresh', async () => {
  vi.useFakeTimers();
  const defaults: ExecutionConfig = { mode: 'byok', localCli: { agentId: null },
    byok: { protocol: 'openai', model: 'model', baseUrl: '', apiKey: '', providerId: null } };
  let limit: unknown = 2000;
  const read = vi.fn(async () => [{ key: 'byok.maxTokens', value: limit }]);
  const ledger = createExecutionSettingsLedger({ defaults, isUnregisteredNamespace: () => false, reportRestoreFailure: vi.fn(),
    port: { getSettingsEffective: read, setSetting: async ({ valueJson }) => { limit = valueJson; } } });
  const listeners = new Set<(scope: SettingsRefreshScope) => void>();
  const effects: ExecutionCredentialEffects<ExecutionCredentialView> = {
    namespace: 'core.execution', refreshPort: {
      publish: ({ namespaces }) => listeners.forEach(listener => listener(namespaces)),
      subscribe: ({ listener }) => { listeners.add(listener); return () => listeners.delete(listener); },
    },
    readLegacyCredential: () => null, clearLegacyCredential: vi.fn(), describeError: String,
    hasTypedKey: () => false, storedKeyIsForOtherEndpoint: () => false, hasUsableKey: () => true,
    storedKeyBlocksProbe: () => false, credentialHint: () => undefined,
  };
  const patches: ExecutionCredentialPatch[] = [];
  const stored = { isSet: true, masked: 'masked', baseUrl: '', maxTokens: 2000 };
  const port = { loadAdminExecutionCredential: async () => stored,
    saveAdminExecutionCredential: async ({ patch }: { patch: ExecutionCredentialPatch }) => { patches.push(patch); return stored; } };
  const { result, unmount } = renderHook(() => {
    const slice = useSettingsSlice({ defaultValue: defaults, load: ledger.loadExecutionConfig, save: ledger.saveExecutionConfig,
      reconcileRefresh: reconcileExecutionConfigRefresh, namespaces: [effects.namespace], refreshPort: effects.refreshPort });
    const credential = useExecutionCredential({ byok: (slice.value ?? defaults).byok, effects, port, onByokChange: vi.fn() }, {});
    return { slice, credential };
  });
  try {
    await act(async () => {});
    const { value, onChange } = result.current.slice;
    expect(value!.byok.maxTokens).toBe(2000);
    act(() => onChange({ ...value!, byok: { ...value!.byok, maxTokens: undefined } }));
    await act(() => vi.advanceTimersByTimeAsync(600).then(() => {}));
    expect(limit).toBe(0);
    expect(read).toHaveBeenCalledTimes(2);
    expect(result.current.slice.value!.byok.maxTokens).toBeUndefined();
    await act(async () => { await result.current.credential.saveSettings(); });
    expect(patches).toEqual([expect.objectContaining({ clearMaxTokens: true })]);
  } finally {
    unmount();
    vi.useRealTimers();
  }
});
