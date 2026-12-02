import { PLACEHOLDER_ENDPOINTS } from '../../../utils/catalog/placeholder-endpoints.js';

/** Untranslated terms shared by the settings catalogs; keep their locale insertion positions.
 *  The base-URL placeholder is a key because the media-providers tab translates its default
 *  label through `t`; both read the one catalog entry so they cannot drift apart. */
export const SETTINGS_DIALOG_UNTRANSLATED_TERMS = {
  BYOK: 'BYOK',
  [PLACEHOLDER_ENDPOINTS.apiBaseUrl]: PLACEHOLDER_ENDPOINTS.apiBaseUrl,
} as const;

/** Client names occupy one contiguous run in every shipped catalog. */
export const SETTINGS_DIALOG_CLIENT_NAMES = {
  'Claude Code': 'Claude Code',
  'Codex': 'Codex',
  'Cursor': 'Cursor',
  'VS Code': 'VS Code',
  'Antigravity': 'Antigravity',
  'Zed': 'Zed',
  'Windsurf': 'Windsurf',
} as const;
