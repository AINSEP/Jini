import { translateKey } from '../../features/i18n/interpolate.js';

/** Hosts can supply a translation hook through PreviewModalShell props. */
export function useT() {
  return translateKey;
}
