/**
 * @file Universal Settings boundary over Jini's canonical settings ledger.
 *
 * This entry has no React, React Native, Expo or Node built-in import. It is safe for a server,
 * a worker, a test and a native host's non-UI code. Inheritance and persistence stay in
 * `@jini-ai/core/settings`; this module only adds app-facing policy and scoping.
 */
// The canonical stale-write refusal. Catch it alongside the module's own errors (or branch on
// name); it carries expectedRevisionSeq and actualRevisionSeq for the addressed layer.
export { SettingsRevisionConflictError } from '@jini-ai/core/settings';
export type { ResolvedSetting, SettingScope, ValueState } from '@jini-ai/core/settings';

export type {
  SettingsAppPolicy, SettingsEnvironment, SettingsFeedPage, SettingsFeedRequest, SettingsHostBinding,
  SettingsKillSwitch, SettingsLayerRequest, SettingsLayerSnapshot, SettingsReadPermissions,
  SettingsReadRequest, SettingsScope, SettingsSetRequest, SettingsWriteOptions,
} from './contracts.js';
export {
  SETTINGS_APP_NOT_ALLOWED, SETTINGS_AUTHORIZATION_DENIED, SETTINGS_CROSS_TENANT,
  SETTINGS_CURSOR_INVALID, SETTINGS_GRANT_REVOKED, SETTINGS_HOST_UNMAPPED, SETTINGS_INPUT_INVALID,
  SETTINGS_KILL_SWITCH_CLOSED, SETTINGS_NAMESPACE_ESCAPE, SETTINGS_POLICY_CHANGED, SETTINGS_POLICY_UNAVAILABLE, SETTINGS_SECRET_DEFINITION,
  SettingsAppNotAllowedError, SettingsAuthorizationError, SettingsCrossTenantError,
  SettingsCursorError, SettingsError, SettingsGrantRevokedError, SettingsHostMappingError,
  SettingsInputError, SettingsKillSwitchClosedError, SettingsNamespaceEscapeError,
  SettingsPolicyChangedError, SettingsPolicyUnavailableError, SettingsSecretDefinitionError,
} from './errors.js';
export type { SettingsAuthorizeFn } from './authorization.js';
export { normalizeSettingsScope, settingsScopeKey } from './scope.js';
export { createSettingsSession, type SettingsSession } from './session.js';
export { SETTINGS_FEED_DEFAULT_LIMIT, SETTINGS_FEED_MAX_LIMIT } from './feed.js';
export {
  createSettingsClient,
  type CreateSettingsClientRequired,
  type SettingsClient,
} from './client.js';
