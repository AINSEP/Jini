import { concreteModelOptions, modelIdentityKind, modelReasoningOptions } from '@jini-ai/agent-runtime/model-selection';
export { modelReasoningOptions, concreteModelOptions as pickerModelOptions };
import type { I18nAdapter } from '../../slots.js';
import type { ChatPaneAgent } from './types.js';

// Model names and timestamps are metadata; only surrounding picker copy is translated.
const passthrough: I18nAdapter['t'] = key => key;

export function isConcretePickerModel({ id }: { id: string }, _optional: Record<string, never> = {}): boolean {
  return modelIdentityKind({ id }) === 'concrete';
}
export function configuredPickerModel(agent: ChatPaneAgent): string | undefined {
  if (agent.supportsConcreteModelSelection === false) return undefined;
  const resolution = agent.defaultModelResolution;
  return resolution?.status === 'resolved' && isConcretePickerModel({ id: resolution.id }) ? resolution.id : undefined;
}
export function pickerModelLabel(agent: ChatPaneAgent | undefined, requested?: string, t: I18nAdapter['t'] = passthrough): string {
  if (!agent) return t('Choose model');
  const id = !requested || requested === 'default' ? configuredPickerModel(agent) : requested;
  if (!id || !isConcretePickerModel({ id })) return t('Choose model');
  return concreteModelOptions(agent).find((row) => row.id === id)?.label || id;
}
export function pickerModelValue(agent: ChatPaneAgent, requested?: string): string {
  const id = requested && requested !== 'default' ? requested : configuredPickerModel(agent);
  return id && concreteModelOptions(agent).some((row) => row.id === id) ? id : '';
}
export function pickerCatalogNote(agent: ChatPaneAgent, t: I18nAdapter['t'] = passthrough): string | undefined {
  const catalog = agent.modelCatalog;
  if (catalog?.freshness === 'stale') return `${t('Cached')} · ${catalog.fetchedAt}`;
  // While the host is still probing, the live list has not failed yet: the rows are the
  // cached/fallback list the inventory contract says to show meanwhile, not an offline verdict.
  if (agent.discoveryPending) return undefined;
  if (catalog?.freshness === 'offline-fallback' || !catalog && agent.models) return t('Suggested models');
  return undefined;
}

export { friendlyModelLabel, flexibleModelLabel as shortModelLabel } from './model-labels.js';
