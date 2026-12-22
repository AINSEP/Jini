/**
 * @file Typed domain errors for `settings`.
 *
 * Purpose:
 * One class per error this module originates, mirroring the
 * `PresentationSettingsNotFoundError`/`PresentationSettingsValidationError`
 * convention a host's own presentation-settings module may use. Route
 * handlers map these 1:1 to HTTP codes.
 */
import { TOOL_PERMISSION_REFUSAL } from "../tool-permissions.js";

export class DefinitionInvalidError extends Error {}
export class ScopeNotAllowedError extends Error {}
export class SecretNotSupportedError extends Error {
  constructor({ message }: { message: string }, optional: ErrorOptions = {}) {
    super(message, optional);
  }
}
export class ValueValidationFailedError extends Error {}
// Defined at the package root so the root `optimistic-concurrency` entry can bridge it without reaching the settings domain.
export { SettingsRevisionConflictError } from '../revision-conflict-error.js';
export class RenameRetypeConflictError extends Error {}
export class AliasDepthExceededError extends Error {}
export class DefinitionTombstonedError extends Error {}
export class DefinitionNotFoundError extends Error {}
export class PurgeRequiredError extends Error {
  constructor({ message }: { message: string }, optional: ErrorOptions = {}) {
    super(message, optional);
  }
}
export class ForbiddenError extends Error {
  readonly #permissionRefusal: string | true;

  get [TOOL_PERMISSION_REFUSAL](): string | true { return this.#permissionRefusal; }

  constructor(message?: string);
  constructor(message: string | undefined, optional: ErrorOptions & { permission?: string });
  constructor(message?: string, optional: ErrorOptions & { permission?: string } = {}) {
    super(message, optional);
    this.#permissionRefusal = optional.permission ?? true;
  }
}

/** : the target `principalId` does not resolve to an active principal in the request's workspace. See docs/decisions/DR-003-settings-ledger-invariants.md. */
export class PrincipalNotFoundError extends Error {
  constructor(
    message: string,
    public readonly principalId: string,
    public readonly workspaceId: string
  ) {
    super(message);
  }
}
