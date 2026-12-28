import { formatUserFacingError, type UserFacingError } from '@jini-ai/core';
import type { UserFacingErrorOptions } from '@jini-ai/core';
import { type Translate } from '@jini-ai/core/text';
import { createOwnerJsonPost, type OwnerRequestOnce } from './owner-request.js';

export interface OwnerRecoveryStatus { isOwner: boolean; available: boolean; desktopOwnerReset: boolean }
export interface OwnerRecoveryPort {
  status(): Promise<OwnerRecoveryStatus>;
  issue(input: { password: string; code?: string }, optional?: Record<string, never>): Promise<{ codes: string[] }>;
  reset(input: { password: string }, optional?: Record<string, never>): Promise<void>;
  recover(input: { code: string; password: string }, optional?: Record<string, never>): Promise<void>;
}

/** `failure` arguments: the caught error, translatable copy, the step id and the submitted secrets. */
export interface OwnerRecoveryFailureArgs { error: unknown; message: string; action: string; step: string; t: Translate; secrets?: string[];
  /** ISO time the error was caught, when the caller formats it later (while rendering). */
  time?: string | undefined }

/**
 * The host injects its single-send `requestOnce`, its API-error describer and its product
 * redaction options (they stay in the host); it builds one client for the page.
 * @complexity O(1) to build.
 */
export function createOwnerRecoveryClient(
  { requestOnce, describeApiError, redactionOptions }: {
    requestOnce: OwnerRequestOnce;
    describeApiError: (required: { e: unknown; fallback: string }) => string;
    redactionOptions: UserFacingErrorOptions;
  },
  { now = () => new Date() }: { now?: () => Date } = {},
): { port: OwnerRecoveryPort; failure: (required: OwnerRecoveryFailureArgs, _options?: Record<string, never>) => UserFacingError } {
  /** Single-send client: never retry a rotation/redemption whose response may have been lost.
   * @complexity O(1), one request per action, kit responses bounded to ten 64-character codes.
   */
  const post = createOwnerJsonPost({ requestOnce });

  const port: OwnerRecoveryPort = {
    status: () => requestOnce<OwnerRecoveryStatus>({ path: '/auth/owner-recovery', init: { cache: 'no-store' } }),
    issue: (input, _optional: Record<string, never> = {}) => post({ path: '/auth/recovery-codes', input }),
    reset: (input, _optional: Record<string, never> = {}) => post({ path: '/auth/reset-owner', input }),
    recover: (input, _optional: Record<string, never> = {}) => post({ path: '/auth/recover-owner', input }),
  };

  /** Preserve the server's specific explanation and provide selectable, redacted incident evidence.
   * Submitted secrets are exact redaction hints because a driver may echo them without a label.
   * @complexity O(diagnostic characters), no requests or clipboard effects; the injected clock is read only without `time`.
   * @example failure({ error, message: 'Recovery settings could not load.', action: 'Reload this page.', step: 'owner-recovery-status', t });
   */
  const failure = ({ error, message, action, step, t, secrets = [], time }: OwnerRecoveryFailureArgs, _options = {}): UserFacingError =>
    formatUserFacingError({ message: describeApiError({ e: error, fallback: t(message) }), action: t(action), step, cause: error },
      { ...redactionOptions, time: time ?? now().toISOString(), exactSecrets: secrets.filter(Boolean) });

  return { port, failure };
}
