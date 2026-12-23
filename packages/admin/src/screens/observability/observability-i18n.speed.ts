import { OBSERVABILITY_LOCALES_SPEED_A } from './observability-i18n.speed-a.js';
import { OBSERVABILITY_LOCALES_SPEED_B } from './observability-i18n.speed-b.js';

/** @file Speed panel copy, keyed by locale like the other observability slices. */
export const OBSERVABILITY_LOCALES_SPEED: Record<string, Record<string, string>> = {
  ...OBSERVABILITY_LOCALES_SPEED_A, ...OBSERVABILITY_LOCALES_SPEED_B,
};
