import { defaultAdminTheme } from '../../core/theme/default.js';

/** Neutral default accent — hosts are expected to override via their own
 *  config/branding; this supplies a usable color when their setting is missing. */
export const DEFAULT_ACCENT_COLOR = defaultAdminTheme.light.primary;

/** One owner for each preset's color and English translation key. Hosts supply translations. */
export const ACCENT_SWATCH_PRESETS = [
  { color: DEFAULT_ACCENT_COLOR, nameKey: 'Charcoal' },
  { color: '#c96442', nameKey: 'Clay' },
  { color: '#7c3aed', nameKey: 'Violet' },
  { color: '#059669', nameKey: 'Green' },
  { color: '#dc2626', nameKey: 'Red' },
  { color: '#d97706', nameKey: 'Amber' },
  { color: '#0891b2', nameKey: 'Teal' },
  { color: '#db2777', nameKey: 'Pink' },
] as const;

/** Keep the existing string palette API for hosts that compose their own swatch lists. */
export const ACCENT_SWATCHES: readonly string[] = ACCENT_SWATCH_PRESETS.map(({ color }) => color);
