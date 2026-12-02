import type { TotpSettingsPort } from '@jini-ai/core/contracts/site/user-management-react';
import { createOwnerJsonPost, type OwnerRequestOnce } from './owner-request.js';

/** Thin site transport: single-send writes never replay a proof after a lost response.
 * The host injects its single-send `requestOnce` and builds one port for the page.
 * @complexity O(1), one request per explicit action; status loads once, no poll.
 */
export function createOwnerMfaPort({ requestOnce }: { requestOnce: OwnerRequestOnce }, _optional: Record<string, never> = {}): TotpSettingsPort {
  const post = createOwnerJsonPost({ requestOnce });
  return {
    status: () => requestOnce({ path: '/auth/mfa', init: { cache: 'no-store' } }),
    enroll: input => post({ path: '/auth/mfa/enroll', input }),
    confirm: input => post({ path: '/auth/mfa/confirm', input }),
    remove: input => post({ path: '/auth/mfa/remove', input }),
  };
}
