import { useEffect, useState } from 'react';
import { useByokFieldValidation } from '../hooks/use-byok-field-validation.hooks.js';
import type { ByokConfig, ProviderPreset } from '@jini-ai/core/contracts/execution';

/** Keep credential disclosure and provider-specific form state local to the selected provider. */
export function useByokProviderForm({ config, onConfigChange, preset, apiKeyStoredExternally, deferMissingFeedback }: {
  config: ByokConfig; onConfigChange: (config: ByokConfig) => void; preset: ProviderPreset | null;
  apiKeyStoredExternally: boolean; deferMissingFeedback: boolean;
}, _options = {}) {
  const [revealKey, setRevealKey] = useState(false);

  /** Whether the operator explicitly picked "Custom…" in the model picker — distinct from "the
   *  saved model simply isn't in the live list". Same UI-local toggle, for the same reason, as
   *  `LocalCliAgentCard`'s: there is nowhere in `ByokConfig` for "mid-typing a custom id" to live. */
  const [explicitCustomModel, setExplicitCustomModel] = useState(false);

  // Provider switches reset model UI state and re-hide the next provider's key.
  useEffect(() => {
    setExplicitCustomModel(false);
    setRevealKey(false);
  }, [config.providerId]);

  const validation = useByokFieldValidation(
    { config, preset, apiKeyStoredExternally }, { deferMissingFeedback },
  );
  const patch = (next: Partial<ByokConfig>) => onConfigChange({ ...config, ...next });
  return { revealKey, setRevealKey, explicitCustomModel, setExplicitCustomModel, validation, patch };
}
