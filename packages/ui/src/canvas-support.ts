// Canvas needs the same UI theme and contexts without loading the artifact renderer or its parser.
export { defaultAdminTheme } from './core/theme/default.js';
export { renderAdminThemeVariables } from './core/theme/stylesheet.js';
export type { AdminTheme, ColorScheme } from './core/theme/types.js';
export { useGlobalKeydown } from './browser/useGlobalKeydown.js';
export { I18nProvider, useI18n } from './features/i18n/context.js';
export { Icon, type IconName } from './react/components/Icon.js';
export { Toast } from './react/components/Toast.js';
export { useT as useRendererT } from './renderers/react/i18n.js';
