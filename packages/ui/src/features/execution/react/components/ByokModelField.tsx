import type { ReactElement } from 'react';
import { agentHandleProps, agentSubHandle } from '@jini-ai/core/agent-handles';
import type { ByokConfig, ModelDiscoveryState, ProviderPreset } from '@jini-ai/core/contracts/execution';
import { useT } from '../../../i18n/index.js';
import { CUSTOM_MODEL_SENTINEL } from '../../constants.js';
import type { useByokFieldValidation } from '../hooks/use-byok-field-validation.hooks.js';
import { SearchableModelSelect } from './SearchableModelSelect.js';

interface ByokModelFieldInput {
  config: ByokConfig;
  patch: (next: Partial<ByokConfig>) => void;
  preset: ProviderPreset | null;
  agentHandle: string | undefined;
  validation: ReturnType<typeof useByokFieldValidation>;
  modelDiscovery: ModelDiscoveryState;
  setExplicitCustomModel: (custom: boolean) => void;
  t: ReturnType<typeof useT>;
  liveModels: readonly string[];
  showModelPicker: boolean;
  customModelActive: boolean;
  modelClassName: string;
}

export function renderByokModelField({
  config, patch, preset, agentHandle, validation, modelDiscovery, setExplicitCustomModel,
  t, liveModels, showModelPicker, customModelActive, modelClassName,
}: ByokModelFieldInput, _optional = {}): ReactElement {
  return (
    <label className="jini-field" onBlurCapture={() => validation.markTouched({ field: 'model' })}>
      <span className="jini-field-label">
        {t('Model')}
        <span className="jini-field-required" aria-hidden="true">
          *
        </span>
      </span>
      {showModelPicker ? (
        <ByokLiveModelSelect
          className={modelClassName}
          agentHandle={agentHandle}
          value={customModelActive ? CUSTOM_MODEL_SENTINEL : config.model}
          liveModels={liveModels}
          patch={patch}
          setExplicitCustomModel={setExplicitCustomModel}
        />
      ) : null}
      {/* Rendered when there is no live list at all (unchanged behaviour, `<datalist>` and all),
          and ALSO alongside the picker while custom mode is active — the second case is what
          keeps an unlisted model id typeable instead of unreachable. */}
      {!showModelPicker || customModelActive ? (
        <ByokModelTextInput
          className={modelClassName}
          value={config.model}
          patch={patch}
          agentHandle={agentHandle}
          suggestions={modelDiscovery.status === 'ok' ? [] : (preset?.preferredModels ?? [])}
        />
      ) : null}
    </label>
  );
}

/** The live-model picker. "Custom…" opens the free-text box beside it; any real pick closes it. */
function ByokLiveModelSelect({
  className, agentHandle, value, liveModels, patch, setExplicitCustomModel,
  useTHook = useT,
}: {
  className: string;
  agentHandle: string | undefined;
  value: string;
  liveModels: readonly string[];
  patch: ByokModelFieldInput['patch'];
  setExplicitCustomModel: (custom: boolean) => void;
  useTHook?: typeof useT;
}) {
  const t = useTHook();
  return (
    <SearchableModelSelect
      className={className}
      ariaLabel={t('Model')}
      searchPlaceholder={t('Search models')}
      testId="jini-byok-model-select"
      searchInputTestId="jini-byok-model-search"
      {...(agentHandle ? { agentHandle: agentSubHandle({ base: agentHandle, action: 'model' }) } : {})}
      value={value}
      models={liveModels.map((model) => ({ id: model, label: model }))}
      additionalOptions={[{ value: CUSTOM_MODEL_SENTINEL, label: t('Custom…') }]}
      onChange={(next) => {
        if (next === CUSTOM_MODEL_SENTINEL) {
          // Open the free-text box WITHOUT clearing `config.model`. Blanking it here would
          // discard a working model the moment someone opened the picker to look at it.
          setExplicitCustomModel(true);
          return;
        }
        setExplicitCustomModel(false);
        patch({ model: next });
      }}
    />
  );
}

/** The free-text Model box, with a `<datalist>` autocomplete when there are suggestions. */
function ByokModelTextInput({
  className, value, patch, agentHandle, suggestions,
  useTHook = useT,
}: {
  className: string;
  value: string;
  patch: ByokModelFieldInput['patch'];
  agentHandle: string | undefined;
  suggestions: readonly string[];
  useTHook?: typeof useT;
}) {
  const t = useTHook();
  const modelListId = 'jini-byok-model-options';
  const showDatalist = suggestions.length > 0;
  return (
    <>
      <input
        className={className}
        list={showDatalist ? modelListId : undefined}
        spellCheck={false}
        value={value}
        onChange={(event) => patch({ model: event.target.value })}
        {...agentHandleProps({}, { base: agentHandle, ...({ action: 'model', role: 'field', label: t('Model') }) })}
      />
      {showDatalist ? (
        <datalist id={modelListId}>
          {suggestions.map((model) => (
            <option key={model} value={model} />
          ))}
        </datalist>
      ) : null}
    </>
  );
}
