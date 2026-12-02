import type { PasskeySettingsPort, PasskeySignInPort } from '@jini-ai/core/contracts/site/user-management-react';
import { createOwnerJsonPost, type OwnerRequestOnce } from './owner-request.js';

/** Explicit ceremonies are single-send requests; lost responses never trigger proof replay.
 * The host injects its single-send `requestOnce` and builds both ports once. @complexity O(1). */
export function createOwnerPasskeyPorts({ requestOnce }: { requestOnce: OwnerRequestOnce }, _optional: Record<string, never> = {}): {
  settings: PasskeySettingsPort; signIn: PasskeySignInPort;
} {
  const post = createOwnerJsonPost({ requestOnce });
  const settings: PasskeySettingsPort = {
    status: () => requestOnce({ path: '/auth/passkeys', init: { cache: 'no-store' } }),
    enroll: input => post({ path: '/auth/passkeys/enroll', input }), confirm: input => post({ path: '/auth/passkeys/confirm', input }), remove: input => post({ path: '/auth/passkeys/remove', input }),
  };
  const signIn: PasskeySignInPort = {
    begin: input => post({ path: '/auth/passkeys/begin-login', input }), complete: async input => { await post({ path: '/auth/passkeys/login', input }); },
  };
  return { settings, signIn };
}
