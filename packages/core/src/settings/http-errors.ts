import type { SettingsErrorMapping } from "../contracts/site/http-kit-settings.js";
import {
  AliasDepthExceededError, DefinitionInvalidError, DefinitionNotFoundError, DefinitionTombstonedError,
  ForbiddenError, PrincipalNotFoundError, RenameRetypeConflictError, ScopeNotAllowedError,
  SecretNotSupportedError, ValueValidationFailedError,
} from "./errors.js";

/**
 * @file The one status, code and caller-facing sentence for each settings domain error, shared by
 * every HTTP surface over the ledger. The sentences are fixed: an error's own message can quote a
 * stored value, a schema or a storage detail. Each route picks the entries it answers, in order.
 */

/** What a caller reads when settings are not ready or the signed-in account cannot be looked up. */
export const SETTINGS_UNAVAILABLE_MESSAGE = "Settings sign-in is temporarily unavailable. Try again.";

export const SETTINGS_HTTP_ERRORS = {
  principalNotFound: { matches: (e) => e instanceof PrincipalNotFoundError, status: 404, code: "PRINCIPAL_NOT_FOUND", message: "The selected account could not be found." },
  definitionNotFound: { matches: (e) => e instanceof DefinitionNotFoundError, status: 404, code: "DEFINITION_NOT_FOUND", message: "The requested setting could not be found." },
  definitionTombstoned: { matches: (e) => e instanceof DefinitionTombstonedError, status: 409, code: "DEFINITION_TOMBSTONED", message: "This setting has been retired." },
  scopeNotAllowed: { matches: (e) => e instanceof ScopeNotAllowedError, status: 400, code: "SCOPE_NOT_ALLOWED", message: "Choose a scope supported by this setting." },
  valueValidationFailed: { matches: (e) => e instanceof ValueValidationFailedError, status: 400, code: "VALUE_VALIDATION_FAILED", message: "Enter a valid value for this setting." },
  forbidden: { matches: (e) => e instanceof ForbiddenError, status: 403, code: "FORBIDDEN", message: "You do not have permission to change this setting." },
  secretNotSupported: { matches: (e) => e instanceof SecretNotSupportedError, status: 400, code: "SECRET_NOT_SUPPORTED", message: "Store the credential through the site's credential settings." },
  definitionInvalid: { matches: (e) => e instanceof DefinitionInvalidError, status: 400, code: "DEFINITION_INVALID", message: "Correct the setting definition and try again." },
  renameRetypeConflict: { matches: (e) => e instanceof RenameRetypeConflictError, status: 409, code: "RENAME_RETYPE_CONFLICT", message: "Reload the setting before changing its name or type." },
  aliasDepthExceeded: { matches: (e) => e instanceof AliasDepthExceededError, status: 409, code: "ALIAS_DEPTH_EXCEEDED", message: "Shorten the setting's alias chain and try again." },
} as const satisfies Record<string, SettingsErrorMapping>;
