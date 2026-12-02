/** Default labels preserve placeholders when no substitution is supplied. */
import { translateKey } from '../../features/i18n/interpolate.js';

/** Hosts can supply a translation hook through PreviewModalShell props. */
export function useT() {
  // The shared fallback translator keeps its identity stable across renders.
  return translateKey;
}
