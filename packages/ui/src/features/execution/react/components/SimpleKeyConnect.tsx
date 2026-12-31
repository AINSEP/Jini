import { useId } from 'react';
import type { ProviderPreset } from '@jini-ai/core/contracts/execution';
import { agentHandleProps } from '@jini-ai/core/agent-handles';
import { useT } from '../../../i18n/index.js';
import type { KeyProviderGuess } from '../../rules.js';
import { SecretInput } from '../../../../react/components/SecretInput.js';
import { useSimpleKeyConnect, type UseSimpleKeyConnectInput } from './SimpleKeyConnect.hooks.js';

type T = ReturnType<typeof useT>;
type Flow = ReturnType<typeof useSimpleKeyConnect>;

export interface SimpleKeyConnectProps extends UseSimpleKeyConnectInput {
  /** Opens the full settings below, where the model picker is. */
  onChangeModel: () => void;
  agentHandle?: string | undefined;
  useTHook?: typeof useT;
  useSimpleKeyConnectHook?: typeof useSimpleKeyConnect;
}

/**
 * One key box and one Connect button, for a host that wants the short way in. The provider is read
 * from the key's start and always shown before anything is sent; the person can pick another one.
 * A saved address other than the provider's default is named too, so no key goes somewhere unseen.
 * Everything the full form offers stays in the host's Advanced section.
 */
export function SimpleKeyConnect({ onChangeModel, agentHandle, useTHook = useT, useSimpleKeyConnectHook = useSimpleKeyConnect, ...input }: SimpleKeyConnectProps) {
  const t = useTHook();
  const flow = useSimpleKeyConnectHook(input);
  const keyInputId = useId();
  return (
    <div className="jini-simple-key">
      {flow.connected ? (
        <ConnectedLine flow={flow} preset={flow.connected} model={input.config.byok.model} onChangeModel={onChangeModel} agentHandle={agentHandle} t={t} />
      ) : null}
      <div className="jini-field">
        <label className="jini-field-label" htmlFor={keyInputId}>
          {flow.connected ? t('Use a different key') : t('Paste your API key')}
        </label>
        <div className="jini-simple-key-row">
          <SecretInput
            id={keyInputId}
            label={t('API key')}
            className="jini-input"
            autoComplete="new-password"
            spellCheck={false}
            value={flow.draft}
            disabled={flow.busy}
            onChange={(event) => flow.setDraft(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') flow.connect(); }}
            {...agentHandleProps({}, { base: agentHandle, action: 'simple-key', role: 'field', label: t('API key') })}
          />
          <button
            type="button"
            className="jini-btn jini-button-primary jini-simple-key-connect"
            disabled={!flow.canConnect}
            onClick={flow.connect}
            {...agentHandleProps({}, { base: agentHandle, action: 'simple-connect', role: 'button', label: t('Connect') })}
          >
            {flow.busy ? t('Connecting…') : t('Connect')}
          </button>
        </div>
        <ProviderChoice flow={flow} presets={input.presets} t={t} />
        {flow.sendsTo !== null && !flow.connected ? (
          <p className="jini-simple-key-sends-to" role="status">{t('Sends to {address}', { address: flow.sendsTo })}</p>
        ) : null}
        {flow.needsAddress ? <AddressField flow={flow} t={t} /> : null}
        {flow.error !== null ? (
          <p className="jini-simple-key-error" role="alert">{errorLine({ error: flow.error, refusedBy: flow.refusedBy, t })}</p>
        ) : null}
      </div>
    </div>
  );
}

/** A refused key is said in plain words; every other failure keeps the provider's own text. */
function errorLine({ error, refusedBy, t }: { error: string; refusedBy: string | null; t: T }): string {
  if (refusedBy !== null) return t('{provider} did not accept this key. Check it and paste it again.', { provider: refusedBy });
  return t('Could not connect: {message}', { message: t(error) });
}

/**
 * What the key's start says, in words, before the provider list. When the person picked another
 * provider than the one the start names, it says both: what the key looks like, and where it goes.
 */
function guessLine({ guess, chosen, t }: { guess: KeyProviderGuess; chosen: ProviderPreset | null; t: T }): string {
  if (guess.kind === 'recognised' && chosen !== null && chosen.id !== guess.preset.id) {
    return t('This looks like a key for {guess}. It will be sent to {provider}.', { guess: guess.preset.title, provider: chosen.title });
  }
  if (guess.kind === 'recognised') return t('Looks like a key for {provider}.', { provider: guess.preset.title });
  if (guess.kind === 'shared') return t('Keys that start like this are used by more than one service. Which one is it for?');
  return t('Which service is this key for?');
}

/** The provider Connect will use, always on screen once something is typed, and always changeable. */
function ProviderChoice({ flow, presets, t }: { flow: Flow; presets: readonly ProviderPreset[]; t: T }) {
  const selectId = useId();
  if (flow.guess.kind === 'empty') return null;
  // Every row whose prefix fits the key comes first, so each of them is offered; the rest follow.
  const candidates = flow.guess.kind === 'shared' ? flow.guess.candidates : [];
  const choices = [...candidates, ...presets.filter((preset) => !preset.custom && !candidates.includes(preset))];
  return (
    <div className="jini-simple-key-provider">
      <span role="status">{guessLine({ guess: flow.guess, chosen: flow.chosen, t })}</span>
      <label className="jini-sr-only" htmlFor={selectId}>{t('Provider')}</label>
      <select
        id={selectId}
        className="jini-input jini-simple-key-select"
        value={flow.chosen?.id ?? ''}
        disabled={flow.busy}
        onChange={(event) => flow.pickPreset(event.target.value || null)}
      >
        <option value="">{t('Choose a provider')}</option>
        {choices.map((preset) => <option key={preset.id} value={preset.id}>{preset.title}</option>)}
      </select>
    </div>
  );
}

/** A provider with no fixed address (one per account) asks for it here, and for the deployment to test. */
function AddressField({ flow, t }: { flow: Flow; t: T }) {
  const inputId = useId();
  const deploymentId = useId();
  return (
    <div className="jini-field">
      <label className="jini-field-label" htmlFor={inputId}>{t('Endpoint address')}</label>
      <input
        id={inputId}
        className="jini-input"
        type="url"
        placeholder="https://"
        value={flow.address}
        disabled={flow.busy}
        onChange={(event) => flow.setAddress(event.target.value)}
      />
      <span className="jini-field-hint">{t('This provider gives each account its own address. Copy it from its console.')}</span>
      <label className="jini-field-label" htmlFor={deploymentId}>{t('Deployment name')}</label>
      <input
        id={deploymentId}
        className="jini-input"
        value={flow.deployment}
        disabled={flow.busy}
        spellCheck={false}
        onChange={(event) => flow.setDeployment(event.target.value)}
      />
      <span className="jini-field-hint">{t('The name you gave the model when you deployed it there.')}</span>
    </div>
  );
}

/**
 * What the saved state says. With a model it reads "Key saved for X · model". With none, nothing has been
 * tested (a test needs a model), so it says only that the key is saved and that no model is chosen. The key
 * is not tested when the page loads, so neither reading says "connected".
 */
function connectedText({ provider, model, t }: { provider: string; model: string; t: T }): string {
  const chosen = model.trim();
  if (!chosen) return t('Key saved for {provider} · no model chosen', { provider });
  return `${t('Key saved for {provider}', { provider })} · ${chosen}`;
}

/** The saved-state line, with Change model and (when the host can) Remove key. */
function ConnectedLine({ flow, preset, model, onChangeModel, agentHandle, t }: {
  flow: Flow; preset: ProviderPreset; model: string; onChangeModel: () => void; agentHandle: string | undefined; t: T;
}) {
  const { remove } = flow;
  return (
    <div className="jini-simple-key-connected" role="status">
      <span className="jini-simple-key-connected-text">{connectedText({ provider: preset.title, model, t })}</span>
      <span className="jini-simple-key-actions">
        <button type="button" className="jini-btn" onClick={onChangeModel}
          {...agentHandleProps({}, { base: agentHandle, action: 'simple-change-model', role: 'button', label: t('Change model') })}>
          {t('Change model')}
        </button>
        {remove.canRemove && !remove.confirming ? (
          <button type="button" className="jini-btn" onClick={remove.askRemove}
            {...agentHandleProps({}, { base: agentHandle, action: 'simple-remove-key', role: 'button', label: t('Remove key') })}>
            {t('Remove key')}
          </button>
        ) : null}
      </span>
      {remove.confirming ? (
        <span className="jini-simple-key-confirm">
          {t('Remove the saved key for {provider}?', { provider: preset.title })}
          <button type="button" className="jini-btn" disabled={remove.removing} onClick={remove.confirmRemove}>
            {remove.removing ? t('Removing…') : t('Remove')}
          </button>
          <button type="button" className="jini-btn" disabled={remove.removing} onClick={remove.cancelRemove}>{t('Cancel')}</button>
        </span>
      ) : null}
    </div>
  );
}
