import { expect, it } from 'vitest';
import { bindAdminRequestAuth } from '../request-auth.js';
type Request = { principal?: { id: string }; kind?: string };
const readers = bindAdminRequestAuth<Request, { id: string }, string>({
  principal: ({ response }) => response.principal, credentialKind: ({ response }) => response.kind,
  missingPrincipal: 'Session middleware must run first.', missingCredentialKind: 'Credential middleware must run first.',
});
it('a missing principal fails closed, while an attached principal keeps identity', () => {
  expect(() => readers.getAuthedPrincipal({})).toThrow('Session middleware must run first.');
  const principal = { id: 'p' };
  expect(readers.getAuthedPrincipal({ principal })).toBe(principal);
});
it('a missing credential kind fails closed, while an attached kind is unchanged', () => {
  expect(() => readers.getAuthedCredentialKind({})).toThrow('Credential middleware must run first.');
  expect(readers.getAuthedCredentialKind({ kind: 'api_key' })).toBe('api_key');
});
