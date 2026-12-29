import { expect, it, vi } from "vitest";
import { requestSignInLink } from "@jini-ai/user-management/members/member-challenge-request";
import type { ToolExecutionContext } from "@jini-ai/core";
import { membersAgentToolCatalog } from "../agent-tools.js";
import { buildMembersRegistrations, createMembersToolContributor, membersDerivedRisk, type MembersToolDeps, type MembersToolRuntimeDeps } from "../tool-registrations.js";
import { expectDiscoverableCommands } from "../../__tests__/command-conformance.js";
import { approvalCard, heldAnswer } from "../../__tests__/approval-card.js";

// The unit imports the challenge module through its package specifier, so the mock must name that specifier.
vi.mock("@jini-ai/user-management/members/member-challenge-request", () => ({ requestSignInLink: vi.fn(async () => ({ delivered: true, token: "private-challenge-token" })) }));
const ctx: ToolExecutionContext = { executionId: "e", principal: { id: "owner" }, run: { id: "r" }, input: { memberId: "member" }, signal: new AbortController().signal };

it("publishes usable command examples for the installed member tools", () => {
  const contributor = createMembersToolContributor({
    catalog: membersAgentToolCatalog, hostReads: { readRef: () => "records_read.member" }, mailTransport: undefined,
  });
  expectDiscoverableCommands(contributor.build({} as MembersToolRuntimeDeps, undefined));
});

it("read projection withholds credentials and private profile fields", async () => {
  const member = { id: "member", email: "person@example.test", status: "active", name: "Person", emailVerifiedAt: "verified", createdAt: "created", updatedAt: "updated", version: 1,
    passwordHash: "secret", note: "private", fields: { secret: true } };
  const deps = { catalog: membersAgentToolCatalog, hostReads: { readRef: () => "read member" }, memberRepo: { findById: async () => member },
    workspaceId: "w", authorize: async () => ({ allowed: true, reason: "grant" }) } as unknown as MembersToolDeps;
  const tool = buildMembersRegistrations(deps).find(item => item.descriptor.id === "members_get_by_id")!;
  expect(await tool.handler(ctx)).toEqual({ member: { id: "member", email: "person@example.test", status: "active", name: "Person", emailVerifiedAt: "verified", createdAt: "created", updatedAt: "updated", version: 1 } });
});

it("denied authorization performs no member write", async () => {
  const removeMember = vi.fn();
  const findById = vi.fn();
  const deps = { catalog: membersAgentToolCatalog, hostReads: { readRef: () => "read member" }, memberRepo: { findById }, removeMember,
    workspaceId: "w", authorize: async () => ({ allowed: false, reason: "denied" }) } as unknown as MembersToolDeps;
  const tool = buildMembersRegistrations(deps).find(item => item.descriptor.id === "members_delete")!;
  await expect(tool.handler(ctx)).rejects.toThrow(/not authorized/);
  expect(findById).not.toHaveBeenCalled();
  expect(removeMember).not.toHaveBeenCalled();
});

const approving = approvalCard();

it("magic-link result exposes delivery only", async () => {
  const deps = { catalog: membersAgentToolCatalog, hostReads: { readRef: () => "read member" }, workspaceId: "w", authorize: async () => ({ allowed: true, reason: "grant" }),
    magicLinkPerEmailLimiter: { check: async () => ({ allowed: true }) }, mailTransport: {}, approvalToolHandler: approving.approvalToolHandler } as unknown as MembersToolDeps;
  const tool = buildMembersRegistrations(deps, approving.surfaces).find(item => item.descriptor.id === "members_request_magic_link")!;
  expect(await tool.handler({ ...ctx, input: { email: "person@example.test" } })).toEqual({ delivered: true, mailDeliveryAvailable: true });
});

it("magic-link settles the mailer first and forwards the email and a string redirectPath to the challenge request", async () => {
  const order: string[] = [];
  vi.mocked(requestSignInLink).mockClear();
  vi.mocked(requestSignInLink).mockImplementationOnce(async () => { order.push("request"); return { delivered: false, challengeId: "ch-1" }; });
  const deps = { catalog: membersAgentToolCatalog, hostReads: { readRef: () => "read member" }, workspaceId: "w", authorize: async () => ({ allowed: true, reason: "grant" }),
    magicLinkPerEmailLimiter: { check: async () => ({ allowed: true }) }, mailTransport: {}, settleMailer: async () => { order.push("settle"); }, approvalToolHandler: approving.approvalToolHandler } as unknown as MembersToolDeps;
  const tool = buildMembersRegistrations(deps, approving.surfaces).find(item => item.descriptor.id === "members_request_magic_link")!;
  expect(await tool.handler({ ...ctx, input: { email: "person@example.test", redirectPath: "/account" } })).toEqual({ delivered: false, mailDeliveryAvailable: true });
  expect(order).toEqual(["settle", "request"]);
  expect(vi.mocked(requestSignInLink).mock.calls[0]?.[0].input).toEqual({ workspaceId: "w", email: "person@example.test", redirectPath: "/account" });
  await tool.handler({ ...ctx, input: { email: "person@example.test", redirectPath: 7 } });
  expect(vi.mocked(requestSignInLink).mock.calls[1]?.[0].input).toEqual({ workspaceId: "w", email: "person@example.test" });
});

it("bound contributors keep host vocabulary and transport when the runtime bag has conflicting fields", async () => {
  const mailTransport = { isDeliveryAvailable: vi.fn(), senderIdentityFor: vi.fn(), renderEmailForSend: vi.fn() };
  const contributor = createMembersToolContributor({
    catalog: membersAgentToolCatalog, hostReads: { readRef: () => "records_read.member" }, mailTransport,
  }, {});
  const runtime = { catalog: [], hostReads: { readRef: () => "wrong_read" }, mailTransport: undefined,
    workspaceId: "w", authorize: async () => ({ allowed: true, reason: "grant" }),
    magicLinkPerEmailLimiter: { check: async () => ({ allowed: true }) }, approvalToolHandler: approving.approvalToolHandler } as unknown as MembersToolDeps;
  const registrations = contributor.build(runtime, approving.surfaces);
  expect(contributor.domain).toBe("members");
  expect(contributor.risk).toBe(membersDerivedRisk);
  const read = registrations.find(item => item.descriptor.id === "members_get_by_id")!;
  expect(JSON.stringify(read.descriptor.inputSchema)).toContain("records_read.member");
  const challenge = registrations.find(item => item.descriptor.id === "members_request_magic_link")!;
  vi.mocked(requestSignInLink).mockClear();
  expect(await challenge.handler({ ...ctx, input: { email: "person@example.test" } }))
    .toEqual({ delivered: true, mailDeliveryAvailable: true });
  expect(vi.mocked(requestSignInLink).mock.calls[0]?.[0].deps.mailTransport).toBe(mailTransport);
});

function signInTool(optional: Parameters<typeof approvalCard>[0] = {}) {
  const card = approvalCard(optional);
  const check = vi.fn(async () => ({ allowed: true }));
  const deps = { catalog: membersAgentToolCatalog, hostReads: { readRef: () => "read member" }, workspaceId: "w", authorize: async () => ({ allowed: true, reason: "grant" }),
    magicLinkPerEmailLimiter: { check }, mailTransport: {}, approvalToolHandler: card.approvalToolHandler } as unknown as MembersToolDeps;
  const tool = buildMembersRegistrations(deps, card.surfaces).find(item => item.descriptor.id === "members_request_magic_link")!;
  vi.mocked(requestSignInLink).mockClear();
  return { card, check, deps, run: () => tool.handler({ ...ctx, input: { email: "person@example.test" } }) };
}

it("magic-link sends nothing while the card is open, then sends once on approval", async () => {
  const person = heldAnswer();
  const h = signInTool({ answer: person.answer });
  const pending = h.run();
  await vi.waitFor(() => expect(h.card.cards).toHaveLength(1));
  expect(h.card.cards[0]?.title).toBe("Send a sign-in link to person@example.test?");
  expect(requestSignInLink).not.toHaveBeenCalled();
  person.approve();
  expect(await pending).toEqual({ delivered: true, mailDeliveryAvailable: true });
  expect(requestSignInLink).toHaveBeenCalledTimes(1);
});

it("magic-link sends nothing and spends no rate-limit budget when the card is declined", async () => {
  const h = signInTool({ answer: async () => ({ confirmed: false, reason: "declined" }) });
  expect(await h.run()).toEqual({ delivered: false, cancelled: true });
  expect(requestSignInLink).not.toHaveBeenCalled();
  expect(h.check).not.toHaveBeenCalled();
});

it("magic-link refuses and sends nothing when the host supplies no approval port", async () => {
  const h = signInTool();
  const tool = buildMembersRegistrations({ ...h.deps, approvalToolHandler: undefined } as unknown as MembersToolDeps, h.card.surfaces)
    .find(item => item.descriptor.id === "members_request_magic_link")!;
  await expect(tool.handler({ ...ctx, input: { email: "person@example.test" } })).rejects.toThrow("MEMBERS_NO_CONFIRMATION_CHANNEL");
  expect(requestSignInLink).not.toHaveBeenCalled();
});

it("separate hosts resolve their own vocabulary without changing the shared catalog", () => {
  const runtime = {} as MembersToolRuntimeDeps;
  const snapshots = ["first_read.member", "second_read.member"].map(readRef => {
    const contributor = createMembersToolContributor({
      catalog: membersAgentToolCatalog, hostReads: { readRef: () => readRef }, mailTransport: undefined,
    });
    return JSON.stringify(contributor.build(runtime, undefined).map(item => item.descriptor));
  });
  expect(snapshots[0]).toContain("first_read.member");
  expect(snapshots[0]).not.toContain("second_read.member");
  expect(snapshots[1]).toContain("second_read.member");
  expect(snapshots[1]).not.toContain("first_read.member");
  expect(JSON.stringify(membersAgentToolCatalog)).toContain("{{read:member}}");
});
