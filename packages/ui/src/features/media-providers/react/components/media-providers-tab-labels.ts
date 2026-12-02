import type { MediaProvidersTabLabels } from './MediaProvidersTab.js';
import type { I18nContextValue } from '../../../i18n/index.js';
import { PLACEHOLDER_ENDPOINTS } from '../../../../utils/catalog/placeholder-endpoints.js';

/** English defaults, keyed like MediaProvidersTabLabels; only absent host labels pass through t. */
const DEFAULT_LABELS = {
  title: 'Media providers',
  description: 'Credentials this host uses to generate images and video.',
  reloadLabel: 'Reload',
  reloadingLabel: 'Reloading…',
  unreachableLabel: 'Could not reach the server. Showing local changes only.',
  emptyStateLabel: 'No media providers configured yet.',
  apiKeyLabel: 'API key',
  apiKeyPlaceholder: 'Paste your API key',
  showKeyLabel: 'Show',
  hideKeyLabel: 'Hide',
  baseUrlLabel: 'Base URL',
  baseUrlPlaceholder: PLACEHOLDER_ENDPOINTS.apiBaseUrl,
  baseUrlDefaultHintTemplate: 'Uses {url} by default.',
  baseUrlInvalidLabel: 'Enter an absolute http:// or https:// URL that is not a private or internal address.',
  modelLabel: 'Model',
  modelPlaceholder: 'Default model',
  savedWithMaskTemplate: 'Saved ({mask})',
  unsavedLabel: 'Unsaved',
  clearLabel: 'Clear',
  saveChangesLabel: 'Save changes',
  savingLabel: 'Saving…',
  savedNoticeLabel: 'Saved.',
  saveErrorLabel: 'Could not save media providers.',
};

export type ResolvedMediaProvidersTabLabels = { [Key in keyof typeof DEFAULT_LABELS]: string };

/** Host-supplied label where given, else the translated English default, in declaration order. */
export function resolveMediaProvidersTabLabels(
  { t }: { t: I18nContextValue['t'] },
  { labels }: { labels?: MediaProvidersTabLabels | undefined } = {},
): ResolvedMediaProvidersTabLabels {
  return Object.fromEntries(Object.entries(DEFAULT_LABELS).map(([key, value]) => [key, labels?.[key as keyof MediaProvidersTabLabels] ?? t(value)])) as ResolvedMediaProvidersTabLabels;
}
