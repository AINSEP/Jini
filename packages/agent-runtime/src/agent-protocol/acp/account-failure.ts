/** Structured metadata retained for ordinary ACP authentication errors. */
/**
 * A structured, provider-agnostic account failure classification. Shaped
 * generically (not AMR-specific field names) so any provider's classifier can
 * satisfy this contract.
 */
export interface AccountFailure {
  /** A stable machine-readable failure code (e.g. `'AUTH_REQUIRED'`). */
  code: string;
  /** A human-readable message describing the failure and how to recover. */
  message: string;
  /** The recovery action the caller should surface to the end user. */
  action: string;
  /** Optional URL to send the user to for taking `action` (e.g. a billing page). */
  actionUrl?: string;
}

/**
 * Builds the `details` payload attached to a promoted account-failure error.
 *
 * @param failure - The classification result to describe.
 * @returns A details object carrying `action` and, when present, `actionUrl`.
 */
export function accountFailureDetails({ failure }: { failure: AccountFailure }, _optional: Record<string, never> = {}): {
  kind: 'account_failure';
  action: string;
  actionUrl?: string;
} {
  return {
    kind: 'account_failure',
    action: failure.action,
    ...(failure.actionUrl ? { actionUrl: failure.actionUrl } : {}),
  };
}
