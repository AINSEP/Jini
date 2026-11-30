import { expect, it } from 'vitest';
import { buildMembersWriteServiceDeps, type MembersWriteServiceSourceDeps } from '../ports.js';
import { memberAuthHarness } from './member-auth.gap-harness.js';

it('assembles the member write collaborators without replacing their identities or optional ports', () => {
  const { deps: existing } = memberAuthHarness();
  const source: MembersWriteServiceSourceDeps = {
    clock: existing.clock, idGen: existing.ids, memberRepo: existing.members, memberTierRepo: existing.tiers,
    memberSubscriptionRepo: existing.subscriptions, memberSessionRepo: existing.sessions, magicLinkRepo: existing.magicLinks,
    mailer: existing.mailer, orFallbackSync: existing.orFallbackSync, principalRepo: existing.principals,
    mailStatus: async () => { throw new Error('Assembly must not read delivery status'); },
    originRegistry: {
      canonicalOrigin: async () => { throw new Error('Assembly must not read the origin'); },
      isAllowedRedirectTarget: async () => false, isAllowedEgressTarget: async () => false,
    },
    mailSenderIdentity: { resolve: async () => ({ email: 'hello@example.test' }) },
    mailTransport: {
      isDeliveryAvailable: () => false,
      senderIdentityFor: () => { throw new Error('Assembly must not resolve a sender'); },
      renderEmailForSend: () => { throw new Error('Assembly must not render mail'); },
    },
  };
  const deps = buildMembersWriteServiceDeps({ deps: source });
  expect(deps).toEqual({
    clock: source.clock, ids: source.idGen, members: source.memberRepo, tiers: source.memberTierRepo,
    subscriptions: source.memberSubscriptionRepo, sessions: source.memberSessionRepo, magicLinks: source.magicLinkRepo,
    mailer: source.mailer, orFallbackSync: source.orFallbackSync, principals: source.principalRepo,
    mailStatus: source.mailStatus, origin: source.originRegistry, senderIdentity: source.mailSenderIdentity, mailTransport: source.mailTransport,
  });
  expect(deps.members).toBe(source.memberRepo);
  expect(deps.sessions).toBe(source.memberSessionRepo);
  expect(deps.ids.newId()).toBe('id-1');
});
