/**
 * @file Typed refusals of the app-facing Settings boundary.
 *
 * The canonical write path keeps its own errors (`SettingsRevisionConflictError`,
 * `ForbiddenError` and `PrincipalNotFoundError` from `@jini-ai/core/settings`); this module only
 * originates the refusals below: policy, authorization cache, grant and cursor.
 */

/** Machine code for malformed input refused before any ledger effect. */
export const SETTINGS_INPUT_INVALID = 'SETTINGS_INPUT_INVALID';

/** Machine code for an app this host does not serve. */
export const SETTINGS_APP_NOT_ALLOWED = 'SETTINGS_APP_NOT_ALLOWED';

/** Machine code for the authoritative kill switch being closed. */
export const SETTINGS_KILL_SWITCH_CLOSED = 'SETTINGS_KILL_SWITCH_CLOSED';

/** Machine code for an app+environment with no workspace/namespace mapping. */
export const SETTINGS_HOST_UNMAPPED = 'SETTINGS_HOST_UNMAPPED';

/** Machine code for a client naming another tenant than its app mapping. */
export const SETTINGS_CROSS_TENANT = 'SETTINGS_CROSS_TENANT';

/** Machine code for a host denial of one permission. */
export const SETTINGS_AUTHORIZATION_DENIED = 'SETTINGS_AUTHORIZATION_DENIED';

/** Machine code for a revoked or superseded grant. */
export const SETTINGS_GRANT_REVOKED = 'SETTINGS_GRANT_REVOKED';

/** Machine code for a host policy change that superseded in-flight work. */
export const SETTINGS_POLICY_CHANGED = 'SETTINGS_POLICY_CHANGED';

/** Machine code for an unavailable host policy generation. */
export const SETTINGS_POLICY_UNAVAILABLE = 'SETTINGS_POLICY_UNAVAILABLE';

/** Machine code for a definition lookup outside the app's bound namespace. */
export const SETTINGS_NAMESPACE_ESCAPE = 'SETTINGS_NAMESPACE_ESCAPE';

/** Machine code for a secret definition reached through the app boundary. */
export const SETTINGS_SECRET_DEFINITION = 'SETTINGS_SECRET_DEFINITION';

/** Machine code for a cursor from another partition or a malformed one. */
export const SETTINGS_CURSOR_INVALID = 'SETTINGS_CURSOR_INVALID';

/** Base class so a host can catch every boundary refusal once. */
export class SettingsError extends Error {
  readonly code: string;

  constructor(required: { code: string; message: string }, optional: ErrorOptions = {}) {
    super(required.message, optional);
    this.name = new.target.name;
    this.code = required.code;
  }
}

/** Malformed input refused before any ledger effect. */
export class SettingsInputError extends SettingsError {
  constructor(required: { message: string }, optional: ErrorOptions = {}) {
    super({ code: SETTINGS_INPUT_INVALID, message: required.message }, optional);
  }
}

/** The app is not in the host's allowlist. */
export class SettingsAppNotAllowedError extends SettingsError {
  readonly appId: string;

  constructor(required: { appId: string }, optional: ErrorOptions = {}) {
    super({ code: SETTINGS_APP_NOT_ALLOWED, message: `App ${required.appId} is not served by this host.` }, optional);
    this.appId = required.appId;
  }
}

/** The authoritative kill switch is closed; nothing is read, written or served from cache. */
export class SettingsKillSwitchClosedError extends SettingsError {
  readonly appId: string;
  readonly environment: string;

  constructor(required: { appId: string; environment: string }, optional: ErrorOptions = {}) {
    super({ code: SETTINGS_KILL_SWITCH_CLOSED, message: `Settings for app ${required.appId} (${required.environment}) are switched off.` }, optional);
    this.appId = required.appId;
    this.environment = required.environment;
  }
}

/** No Jini workspace or namespace is configured for this app and environment. */
export class SettingsHostMappingError extends SettingsError {
  readonly appId: string;
  readonly environment: string;

  constructor(required: { appId: string; environment: string }, optional: ErrorOptions = {}) {
    super({ code: SETTINGS_HOST_UNMAPPED, message: `No Jini settings host is configured for app ${required.appId} (${required.environment}).` }, optional);
    this.appId = required.appId;
    this.environment = required.environment;
  }
}

/** The client's workspace disagrees with the workspace its app mapping names. */
export class SettingsCrossTenantError extends SettingsError {
  constructor(optional: ErrorOptions = {}) {
    super({ code: SETTINGS_CROSS_TENANT, message: 'The app mapping belongs to a different workspace than this settings client.' }, optional);
  }
}

/** The host denied one permission for this actor and target. */
export class SettingsAuthorizationError extends SettingsError {
  readonly permission: string;
  readonly reason: string;

  constructor(required: { permission: string; reason: string }, optional: ErrorOptions = {}) {
    super({ code: SETTINGS_AUTHORIZATION_DENIED, message: `Not authorized for '${required.permission}' (${required.reason}).` }, optional);
    this.permission = required.permission;
    this.reason = required.reason;
  }
}

/** The grant this client was created in was revoked or replaced; reconnect after a new grant. */
export class SettingsGrantRevokedError extends SettingsError {
  constructor(optional: ErrorOptions = {}) {
    super({ code: SETTINGS_GRANT_REVOKED, message: 'This settings grant was revoked or replaced; reconnect after the host grants access again.' }, optional);
  }
}

/** The host policy was superseded after this client captured it; reconnect to capture the new one. */
export class SettingsPolicyChangedError extends SettingsError {
  constructor(optional: ErrorOptions = {}) {
    super({ code: SETTINGS_POLICY_CHANGED, message: 'The host settings policy changed; reconnect to continue.' }, optional);
  }
}

/** The host could not supply the generation needed to check access. */
export class SettingsPolicyUnavailableError extends SettingsError {
  constructor(optional: ErrorOptions = {}) {
    super({ code: SETTINGS_POLICY_UNAVAILABLE, message: 'The host settings policy could not be checked. Try again.' }, optional);
  }
}

/** A definition lookup asked for a namespace the app is not bound to. */
export class SettingsNamespaceEscapeError extends SettingsError {
  readonly requested: string;
  readonly bound: string;

  constructor(required: { requested: string; bound: string }, optional: ErrorOptions = {}) {
    super({ code: SETTINGS_NAMESPACE_ESCAPE, message: `Settings lookup for '${required.requested}' left the app-bound namespace '${required.bound}'.` }, optional);
    this.requested = required.requested;
    this.bound = required.bound;
  }
}

/** A definition reached through the app boundary is secret; its value is never app-readable. */
export class SettingsSecretDefinitionError extends SettingsError {
  readonly namespace: string;
  readonly key: string;

  constructor(required: { namespace: string; key: string }, optional: ErrorOptions = {}) {
    super({ code: SETTINGS_SECRET_DEFINITION, message: `Setting '${required.namespace}.${required.key}' is secret and is not readable through this app boundary.` }, optional);
    this.namespace = required.namespace;
    this.key = required.key;
  }
}

/** A cursor is malformed or belongs to another partition. */
export class SettingsCursorError extends SettingsError {
  constructor(required: { message: string }, optional: ErrorOptions = {}) {
    super({ code: SETTINGS_CURSOR_INVALID, message: required.message }, optional);
  }
}
