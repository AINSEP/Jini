import { useEffect, useRef, useState } from 'react';
import type { ByokConfig, ExecutionConfig, ModelDiscoveryState, ProviderPreset } from '@jini-ai/core/contracts/execution';
import { isValidApiBaseUrl, nextConfigForPresetSelect, presetRequiresApiKey, recognizeKeyProvider, resolveSelectedPreset } from '../../rules.js';
import type { useExecutionTab } from '../hooks/useExecutionTab.js';
import type { ExecutionCredentialController, ExecutionCredentialSaveState, ExecutionCredentialView } from '../hooks/use-execution-credential.hooks.js';

/**
 * What the paste-and-Connect form needs from the host's credential controller. The same save
 * paths as the full form's Save key and Save settings buttons: there is no second way to store a key.
 * `removeKey` is optional; without it the connected line offers no Remove key.
 */
export type SimpleKeyConnectHost =
  Pick<ExecutionCredentialController<ExecutionCredentialView>, 'stored' | 'storedKeyIsForOtherEndpoint' | 'saveState' | 'settingsSaveState' | 'saveKey' | 'saveSettings'>
  & { removeKey?: (() => Promise<void>) | undefined };

type ConnectStep =
  | { status: 'idle' }
  | { status: 'listing'; byok: ByokConfig; preset: ProviderPreset }
  | { status: 'checking'; byok: ByokConfig }
  | { status: 'saving'; byok: ByokConfig }
  | { status: 'storing'; keyed: boolean }
  | { status: 'failed'; message: string; refusedBy?: string | undefined };

type Tab = Pick<ReturnType<typeof useExecutionTab>, 'connectionTest' | 'modelDiscovery' | 'testConnection' | 'loadModels'>;
type CommitBaseUrl = (required: { endpoint: Pick<ByokConfig, 'providerId' | 'protocol' | 'baseUrl'> }) => void;

export interface UseSimpleKeyConnectInput {
  config: ExecutionConfig;
  onConfigChange: (config: ExecutionConfig) => void;
  presets: readonly ProviderPreset[];
  tab: Tab;
  canListModels: boolean;
  commitBaseUrl: CommitBaseUrl;
  host: SimpleKeyConnectHost;
}

/**
 * A preset with no default address (a per-account endpoint) needs one typed before Connect, and the
 * name of a deployment on it: such an endpoint serves the account's own deployments and has no model
 * list to read (the server refuses discovery there), so the typed name is the model Connect tests.
 */
export function presetNeedsAddress({ preset }: { preset: ProviderPreset | null }): boolean {
  return preset !== null && !preset.custom && !preset.baseUrl.trim();
}

/** Whether Connect has all it needs: a provider on screen, a key unless it needs none, and for a per-account endpoint its address and deployment. */
function readyToConnect({ chosen, draft, address, deployment }: { chosen: ProviderPreset | null; draft: string; address: string; deployment: string }): boolean {
  if (chosen === null) return false;
  if (!draft.trim() && presetRequiresApiKey({ preset: chosen })) return false;
  if (!presetNeedsAddress({ preset: chosen })) return true;
  return isValidApiBaseUrl({ raw: address.trim() }) && deployment.trim().length > 0;
}

/** A provider's error text with the typed key taken out, in case the provider echoed it back. */
function withoutKey({ message, apiKey }: { message: string; apiKey: string }): string {
  const key = apiKey.trim();
  return key ? message.split(key).join('[key hidden]') : message;
}

/** The failed step for a probe the tab reported, naming the provider when it refused the key. */
function probeFailure({ failure, presets }: {
  failure: { message: string; refusedKeyProviderId?: string | undefined }; presets: readonly ProviderPreset[];
}): ConnectStep {
  const refusedBy = presets.find((preset) => preset.id === failure.refusedKeyProviderId && !preset.custom)?.title;
  return { status: 'failed', message: failure.message, refusedBy };
}

function firstModel(discovery: ModelDiscoveryState): string {
  return discovery.status === 'ok' ? (discovery.models[0] ?? '') : '';
}

/** The config Connect will test: the chosen preset, through the same rule a chip click uses. */
function candidateByok({ config, preset, apiKey, address, deployment }: { config: ByokConfig; preset: ProviderPreset; apiKey: string; address: string; deployment: string }): ByokConfig {
  const next = nextConfigForPresetSelect({ config, preset });
  if (presetNeedsAddress({ preset })) return { ...next, apiKey, baseUrl: address.trim(), model: deployment.trim() };
  return { ...next, apiKey, baseUrl: next.baseUrl.trim() || preset.baseUrl };
}

/**
 * The address Connect would send the key to, when that is not the provider's own default: a saved
 * draft for the provider can hold another one, and nothing on screen has shown it yet. `null` for the
 * default, and for a per-account provider, whose address the person types into a field on screen.
 */
function addressOffDefault({ byok, preset }: { byok: ByokConfig; preset: ProviderPreset }): string | null {
  if (presetNeedsAddress({ preset })) return null;
  const address = byok.baseUrl.trim();
  return address === preset.baseUrl.trim() ? null : address;
}

/**
 * What Connect would test and send the key to, and the address to name beforehand when it is not the
 * default. The address is named only while Connect has what it needs, so it is never a stale line.
 */
function connectTarget({ config, chosen, draft, address, deployment }: {
  config: ByokConfig; chosen: ProviderPreset | null; draft: string; address: string; deployment: string;
}): { candidate: ByokConfig | null; sendsTo: string | null } {
  if (chosen === null) return { candidate: null, sendsTo: null };
  const candidate = candidateByok({ config, preset: chosen, apiKey: draft.trim(), address, deployment });
  const ready = readyToConnect({ chosen, draft, address, deployment });
  return { candidate, sendsTo: ready ? addressOffDefault({ byok: candidate, preset: chosen }) : null };
}

/** Which provider Connect would use: the person's pick, else a key start that names exactly one. */
function useChosenPreset({ presets, draft }: { presets: readonly ProviderPreset[]; draft: string }) {
  const [pickedId, setPickedId] = useState<string | null>(null);
  const guess = recognizeKeyProvider({ apiKey: draft, presets });
  const picked = pickedId === null ? null : presets.find((preset) => preset.id === pickedId) ?? null;
  // A host that offers one provider has already chosen it: there is nothing to ask.
  const choices = presets.filter((preset) => !preset.custom);
  const only = choices.length === 1 ? choices[0] ?? null : null;
  const chosen = picked ?? (guess.kind === 'recognised' ? guess.preset : only);
  return { guess, chosen, setPickedId };
}

/** The model Connect tests and saves: one already set, else the provider's first listed, else its first preferred. */
function defaultModel({ byok, preset, discovery }: { byok: ByokConfig; preset: ProviderPreset; discovery: ModelDiscoveryState }): string {
  return byok.model.trim() || firstModel(discovery) || (preset.preferredModels[0] ?? '');
}

/** The model list answered: pick the default model and test with it (the test needs one), or say what failed. */
function useListingStep({ step, setStep, input }: { step: ConnectStep; setStep: (step: ConnectStep) => void; input: UseSimpleKeyConnectInput }) {
  const { tab } = input;
  useEffect(() => {
    if (step.status !== 'listing') return;
    if (tab.modelDiscovery.status === 'error') {
      setStep(probeFailure({ failure: tab.modelDiscovery, presets: input.presets }));
      return;
    }
    if (tab.modelDiscovery.status !== 'ok') return;
    const model = defaultModel({ byok: step.byok, preset: step.preset, discovery: tab.modelDiscovery });
    if (!model) {
      setStep({ status: 'failed', message: 'No model was found to test this key with. Choose one under Advanced.' });
      return;
    }
    const byok = { ...step.byok, model };
    setStep({ status: 'checking', byok });
    tab.testConnection(byok);
  }, [step, tab, setStep, input.presets]);
}

/** The test answered: put the tested config in place, or say what failed. */
function useCheckingStep({ step, setStep, input }: { step: ConnectStep; setStep: (step: ConnectStep) => void; input: UseSimpleKeyConnectInput }) {
  const { tab, config, onConfigChange } = input;
  useEffect(() => {
    if (step.status !== 'checking') return;
    if (tab.connectionTest.status === 'error') {
      setStep(probeFailure({ failure: tab.connectionTest, presets: input.presets }));
      return;
    }
    if (tab.connectionTest.status !== 'ok') return;
    onConfigChange({ ...config, byok: step.byok });
    setStep({ status: 'saving', byok: step.byok });
  }, [step, tab.connectionTest, config, onConfigChange, setStep, input.presets]);
}

/** Once the host renders the tested config, save it through its own Save key and Save settings. */
function useSavingStep({ step, setStep, input }: { step: ConnectStep; setStep: (step: ConnectStep) => void; input: UseSimpleKeyConnectInput }) {
  const { config, host } = input;
  useEffect(() => {
    if (step.status !== 'saving') return;
    // The host's save functions read the config of the render they came from, so wait for this one.
    if (config.byok.providerId !== step.byok.providerId || config.byok.apiKey !== step.byok.apiKey) return;
    const keyed = step.byok.apiKey.trim().length > 0;
    setStep({ status: 'storing', keyed });
    void host.saveKey();
    void host.saveSettings();
  }, [step, config.byok, host, setStep]);
}

function failedSave(states: readonly ExecutionCredentialSaveState[]): string | null {
  for (const state of states) if (state.status === 'error') return state.message;
  return null;
}

/** Both saves answered: done (the typed key is cleared), or the host's own words for what failed. */
function useStoringStep({ step, setStep, input, setDraft }: {
  step: ConnectStep; setStep: (step: ConnectStep) => void; input: UseSimpleKeyConnectInput; setDraft: (draft: string) => void;
}) {
  const { saveState, settingsSaveState } = input.host;
  useEffect(() => {
    if (step.status !== 'storing') return;
    const message = failedSave([saveState, settingsSaveState]);
    if (message !== null) {
      // Let Connect's own key save answer first, so its success is not later read as a newer save.
      if (saveState.status === 'saving') return;
      setStep({ status: 'failed', message });
      return;
    }
    const keySaved = !step.keyed || saveState.status === 'saved';
    if (!keySaved || settingsSaveState.status !== 'saved') return;
    setDraft('');
    setStep({ status: 'idle' });
  }, [step, saveState, settingsSaveState, setStep, setDraft]);
}

/**
 * A key save that succeeds after a failure (the full form's Save key) makes the failure line stale.
 * Only a change to `saved` counts, so an older success never hides a fresh failure.
 */
function useLaterSaveClearsFailure({ step, setStep, saveStatus }: {
  step: ConnectStep; setStep: (step: ConnectStep) => void; saveStatus: ExecutionCredentialSaveState['status'];
}) {
  const previous = useRef(saveStatus);
  useEffect(() => {
    const before = previous.current;
    previous.current = saveStatus;
    if (before !== 'saved' && saveStatus === 'saved' && step.status === 'failed') setStep({ status: 'idle' });
  }, [saveStatus, step.status, setStep]);
}

/** Remove key: one confirm step, then the host's own removal. A failure is shown, not swallowed. */
function useRemoveKey({ host, setStep }: { host: SimpleKeyConnectHost; setStep: (step: ConnectStep) => void }) {
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const removeKey = host.removeKey;
  const confirmRemove = () => {
    if (!removeKey) return;
    setRemoving(true);
    removeKey().then(
      () => { setRemoving(false); setConfirming(false); },
      (error: unknown) => {
        setRemoving(false);
        setStep({ status: 'failed', message: error instanceof Error ? error.message : String(error) });
      },
    );
  };
  return { canRemove: Boolean(removeKey), confirming, removing, askRemove: () => setConfirming(true), cancelRemove: () => setConfirming(false), confirmRemove };
}

/** Whether the saved state is a usable connection for the selected provider. */
function connectedPreset({ config, presets, host }: Pick<UseSimpleKeyConnectInput, 'config' | 'presets' | 'host'>): ProviderPreset | null {
  const preset = resolveSelectedPreset({ presets, config: config.byok });
  if (!preset) return null;
  if (!presetRequiresApiKey({ preset })) return config.byok.model.trim() ? preset : null;
  return host.stored?.isSet === true && !host.storedKeyIsForOtherEndpoint ? preset : null;
}

/**
 * The paste-and-Connect flow. The typed key stays in this hook, out of the host's config, until the
 * person presses Connect with a provider on screen, so nothing is sent while they type and a key is
 * never tried against a provider they did not see. Connect lists the provider's models (the test
 * needs one), tests with the first, and saves only a key that worked, through the host's own two
 * save calls.
 */
export function useSimpleKeyConnect(input: UseSimpleKeyConnectInput, _optional: Record<string, never> = {}) {
  const { config, presets, tab, canListModels, commitBaseUrl, host } = input;
  const [draft, setDraft] = useState('');
  const [address, setAddress] = useState('');
  const [deployment, setDeployment] = useState('');
  const [step, setStep] = useState<ConnectStep>({ status: 'idle' });
  const { guess, chosen, setPickedId } = useChosenPreset({ presets, draft });
  const needsAddress = presetNeedsAddress({ preset: chosen });
  const busy = step.status !== 'idle' && step.status !== 'failed';
  const canConnect = !busy && readyToConnect({ chosen, draft, address, deployment });
  // The line the person reads before Connect and the config Connect commits come from this one value.
  const { candidate: byok, sendsTo } = connectTarget({ config: config.byok, chosen, draft, address, deployment });

  const connect = () => {
    if (!canConnect || chosen === null || byok === null) return;
    commitBaseUrl({ endpoint: byok });
    if (canListModels && !needsAddress) {
      setStep({ status: 'listing', byok, preset: chosen });
      tab.loadModels(byok);
      return;
    }
    const model = defaultModel({ byok, preset: chosen, discovery: { status: 'idle' } });
    if (!model) {
      setStep({ status: 'failed', message: 'No model was found to test this key with. Choose one under Advanced.' });
      return;
    }
    setStep({ status: 'checking', byok: { ...byok, model } });
    tab.testConnection({ ...byok, model });
  };
  useListingStep({ step, setStep, input });
  useCheckingStep({ step, setStep, input });
  useSavingStep({ step, setStep, input });
  useStoringStep({ step, setStep, input, setDraft });
  useLaterSaveClearsFailure({ step, setStep, saveStatus: host.saveState.status });
  const remove = useRemoveKey({ host, setStep });

  return {
    draft,
    setDraft: (value: string) => { setDraft(value); setPickedId(null); if (step.status === 'failed') setStep({ status: 'idle' }); },
    address, setAddress,
    deployment, setDeployment,
    guess, chosen, pickPreset: setPickedId, needsAddress, sendsTo,
    canConnect, busy, connect,
    error: step.status === 'failed' ? withoutKey({ message: step.message, apiKey: draft }) : null,
    refusedBy: step.status === 'failed' ? step.refusedBy ?? null : null,
    connected: busy || draft.trim() ? null : connectedPreset({ config, presets, host }),
    remove,
  };
}
