/** Raised on a malformed identity input (blank username, etc.). */
export class IdentityValidationError extends Error {
  constructor({ message }: { message: string }, optional: ErrorOptions = {}) {
    super(message, optional);
  }
}
/** The host has not supplied the recovery storage required for this operation. */
export class OwnerRecoveryStoreMissingError extends IdentityValidationError {
  readonly code = 'owner-recovery-store-missing';

  constructor({ refused }: { refused: 'no recovery codes were issued' | 'the owner password was not reset' | 'the owner account was not recovered' }, optional: ErrorOptions = {}) {
    super({ message: `Owner recovery storage is unavailable, so ${refused}. Ask the host operator to check the recovery-code store. Details: owner-recovery-store-missing` }, optional);
  }
}

const OWNER_RECOVERY_FAILURE_MESSAGES = {
  'recovery-entropy': 'Recovery code generation failed. Try again after the host operator checks the entropy source. Details: recovery-entropy',
  'owner-reset-verification': 'The new owner password could not be verified. No recovery changes were saved. Ask the host operator to check password hashing. Details: owner-reset-verification',
} as const;

/** An operational failure with fixed, safe guidance for the caller. */
export class OwnerRecoveryFailureError extends Error {
  readonly code: keyof typeof OWNER_RECOVERY_FAILURE_MESSAGES;

  constructor({ code }: { code: keyof typeof OWNER_RECOVERY_FAILURE_MESSAGES }, optional: ErrorOptions = {}) {
    super(OWNER_RECOVERY_FAILURE_MESSAGES[code], optional);
    this.code = code;
  }
}
/** The fixed public text of a refused MFA login proof (wrong, replayed or expired code). */
export const MFA_PROOF_REFUSED_MESSAGE = 'The authenticator code was not accepted or has expired. Enter a fresh code, or sign in again to start a new attempt.';

/**
 * A refused MFA proof: a failure whose text a login route may put in a response body.
 * Its message is always {@link MFA_PROOF_REFUSED_MESSAGE}, so no proof, token or collaborator text can
 * reach the caller through it. Extends {@link IdentityValidationError} so existing 400 mappings hold.
 */
export class MfaProofRefusedError extends IdentityValidationError {
  constructor(_required: Record<string, never> = {}, optional: ErrorOptions = {}) {
    super({ message: MFA_PROOF_REFUSED_MESSAGE }, optional);
  }
}
/** The saved authenticator cannot be opened, so its code cannot be verified. */
export class MfaSecretUnavailableError extends Error {
  static readonly publicMessage = 'Your saved authenticator could not be read. You can still sign in with a recovery code or passkey.';

  constructor(_required: Record<string, never> = {}, optional: ErrorOptions = {}) {
    super(MfaSecretUnavailableError.publicMessage, optional);
  }
}
/** Raised when a referenced principal/user/role/policy is not found. */
export class IdentityNotFoundError extends Error {
  constructor({ message }: { message: string }, optional: ErrorOptions = {}) {
    super(message, optional);
  }
}
/**
 * Raised on a unique-constraint clash (duplicate `username` in a workspace). Also
 * raised by `deleteRole`/`deletePolicy` (`admin-crud-service.ts`) when the target still has
 * live references — the same 409 `RESOURCE_CONFLICT` shape, a `details.field`
 * distinguishes the two cases at the route layer (errors.spec.md §3).
 * See docs/decisions/DR-001-identity-and-session-boundary.md.
 */
export class IdentityConflictError extends Error {
  /** Rename conflicts carry a precise reason; legacy conflicts retain their existing contract. */
  readonly code?: "RESOURCE_CONFLICT" | "USER_IN_TRASH" | "USERNAME_IN_TRASH";
  constructor({ message, code }: { message: string; code?: "RESOURCE_CONFLICT" | "USER_IN_TRASH" | "USERNAME_IN_TRASH" }, optional: ErrorOptions = {}) {
    super(message, optional);
    if (code !== undefined) this.code = code;
  }
}
/** Raised by `login` on bad credentials, a disabled principal, or a blank field. See docs/decisions/DR-001-identity-and-session-boundary.md. */
export class AuthInvalidCredentialsError extends Error {
  constructor({ message }: { message: string }, optional: ErrorOptions = {}) {
    super(message, optional);
  }
}

/**
 * — raised by `disablePrincipal` when the target is the seeded owner
 * principal, or when disabling would drop the workspace's active owner-`*` count to zero. Maps to
 * 409 `OWNER_REQUIRED` (errors.spec.md §2) — a pre-existing registered code that had no HTTP
 * emission site until this amendment gave `DISABLE_PRINCIPAL` a route.
 * See docs/decisions/DR-001-identity-and-session-boundary.md.
 */
export class OwnerRequiredError extends Error {
  constructor({ message }: { message: string }, optional: ErrorOptions = {}) {
    super(message, optional);
  }
}

/**
 * — raised by `writePolicyPermission` when the permission string is
 * not in the registered catalog. Maps to 400 `PERMISSION_UNKNOWN` (errors.spec.md §2) — kept
 * distinct from `IdentityValidationError` (plain `VALIDATION_ERROR`) so the route can emit the
 * correct typed code without string-matching the message.
 * See docs/decisions/DR-001-identity-and-session-boundary.md.
 */
export class PermissionUnknownError extends Error {
  constructor({ message }: { message: string }, optional: ErrorOptions = {}) {
    super(message, optional);
  }
}

/**
 * Raised when a grant-writing transition's caller-permission gate fails
 * (e.g. `ASSIGN_ROLE` called by a principal without `role.manage`). Maps to
 * 403 `FORBIDDEN` (errors.spec.md §2) — distinct from `GrantExceedsIssuerError`,
 * which is the clamp on the *grant's contents*, not the base gate.
 * See docs/decisions/DR-001-identity-and-session-boundary.md.
 */
export class IdentityForbiddenError extends Error {
  readonly permission: string;
  readonly reason: string;

  constructor({ message, permission, reason }: { message: string; permission: string; reason: string }, optional: ErrorOptions = {}) {
    super(message, optional);
    this.permission = permission;
    this.reason = reason;
  }
}

/**
 * Raised when a grant-writing transition (`ASSIGN_ROLE`, `ATTACH_POLICY`, and
 * future `ISSUE_API_KEY`/`WRITE_POLICY_PERMISSION`) would confer a permission
 * the caller does not itself hold unconstrained ( grant-authority
 * clamp, feature.spec.md). Maps to 403 `GRANT_EXCEEDS_ISSUER`
 * (errors.spec.md §2/§3) — `offendingPermissions` is the exact `details`
 * payload shape that error code specifies.
 * See docs/decisions/DR-001-identity-and-session-boundary.md.
 */
export class GrantExceedsIssuerError extends Error {
  readonly offendingPermissions: string[];

  constructor({ message, offendingPermissions }: { message: string; offendingPermissions: string[] }, optional: ErrorOptions = {}) {
    super(message, optional);
    this.offendingPermissions = offendingPermissions;
  }
}

/** Raised before a guarded mutation when its host has not bound atomic identity storage. */
export class IdentityTransactionRequiredError extends Error {
  constructor(required: Record<string, never>, optional: ErrorOptions = {}) {
    super("identity mutation requires a transaction port", optional);
  }
}
