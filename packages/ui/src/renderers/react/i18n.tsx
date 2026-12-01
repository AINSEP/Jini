/** Default labels preserve placeholders when no substitution is supplied. */
import { interpolate } from '../../features/i18n/context.hooks.js';
import type { TranslationVars } from '../../features/i18n/types.js';

// Keep the previous fallback translator identity stable across renders.
const translate = (key: string, vars?: TranslationVars): string => interpolate({ template: key, vars });

/** Hosts can supply a translation hook through PreviewModalShell props. */
export function useT() {
  return translate;
}
