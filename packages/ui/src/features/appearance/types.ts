/**
 * Origin: `AppearanceSection` in `SettingsDialog.tsx` (theme segmented
 * control + accent-color swatch grid + custom color picker), GENERIC per
 * `ADS-memory/reports/jini-port/recon/r6-god-component-internals.md` §1.3. See
 * `archived UI provenance ledger` for the full provenance note.
 */

/** `'system'` in addition to this package's `AppearanceTheme` ('light' |
 *  'dark') — the origin's segmented control has a third "follow the OS"
 *  option that `applyAppearanceToDocument` already models as "theme
 *  omitted." */
export type { ColorSchemePreference as SettingsThemeChoice } from '../../core/theme/types.js';
