import { expect, it } from "vitest";
import { buildMembersWriteServiceDeps, type MembersWriteServiceSourceDeps } from "../ports.js";
import { memberAuthHarness, memberRow, WS } from "./member-auth.gap-harness.js";

it("assembles the supplied member ports and writes through the original repository", async () => {
  const { deps } = memberAuthHarness();
  const source: MembersWriteServiceSourceDeps = {
    clock: deps.clock, idGen: deps.ids, memberRepo: deps.members, memberTierRepo: deps.tiers,
    memberSubscriptionRepo: deps.subscriptions, memberSessionRepo: deps.sessions,
    magicLinkRepo: deps.magicLinks, mailer: deps.mailer, orFallbackSync: deps.orFallbackSync,
    principalRepo: deps.principals,
  };
  const assembled = buildMembersWriteServiceDeps({ deps: source });
  expect(assembled).toEqual({
    clock: source.clock, ids: source.idGen, members: source.memberRepo, tiers: source.memberTierRepo,
    subscriptions: source.memberSubscriptionRepo, sessions: source.memberSessionRepo,
    magicLinks: source.magicLinkRepo, mailer: source.mailer, orFallbackSync: source.orFallbackSync,
    principals: source.principalRepo, mailStatus: undefined, origin: undefined,
    senderIdentity: undefined, mailTransport: undefined,
  });
  expect(assembled.members).toBe(source.memberRepo);
  expect(assembled.clock).toBe(source.clock);
  expect(assembled.ids).toBe(source.idGen);
  await assembled.members.save(memberRow());
  expect(await source.memberRepo.findById({ workspaceId: WS, id: "m-1" })).toEqual(memberRow());
});

it("preserves configured mail and origin ports in the assembled bundle", async () => {
  const { deps } = memberAuthHarness();
  const source: MembersWriteServiceSourceDeps = {
    clock: deps.clock, idGen: deps.ids, memberRepo: deps.members, memberTierRepo: deps.tiers,
    memberSubscriptionRepo: deps.subscriptions, memberSessionRepo: deps.sessions,
    magicLinkRepo: deps.magicLinks, mailer: deps.mailer, orFallbackSync: deps.orFallbackSync,
    principalRepo: deps.principals,
    mailStatus: async () => ({ state: "ready", warnings: [], lanes: [] }),
    originRegistry: {
      canonicalOrigin: async () => ({ scheme: "https", host: "members.example.test", source: "workspace-setting", verifiedAt: "2026-01-01T00:00:00.000Z" }),
      isAllowedRedirectTarget: async () => false, isAllowedEgressTarget: async () => false,
    },
    mailSenderIdentity: { resolve: async () => ({ email: "signin@example.test", name: "Members" }) },
    mailTransport: {
      isDeliveryAvailable: candidate => candidate === deps.mailer,
      senderIdentityFor: (_required, optional) => {
        if (!optional?.senderIdentity) throw new Error("sender identity missing");
        return optional.senderIdentity;
      },
      renderEmailForSend: ({ html }) => ({ subject: "Sign in", html, text: "Sign in" }),
    },
  };
  const assembled = buildMembersWriteServiceDeps({ deps: source });
  expect(assembled.mailStatus).toBe(source.mailStatus);
  expect(assembled.origin).toBe(source.originRegistry);
  expect(assembled.senderIdentity).toBe(source.mailSenderIdentity);
  expect(assembled.mailTransport).toBe(source.mailTransport);
  expect(await assembled.mailStatus?.()).toEqual({ state: "ready", warnings: [], lanes: [] });
  expect(await assembled.senderIdentity?.resolve({ workspaceId: WS, fallback: { email: "fallback@example.test" } }))
    .toEqual({ email: "signin@example.test", name: "Members" });
  expect(assembled.mailTransport?.isDeliveryAvailable(assembled.mailer)).toBe(true);
});
