import { describe, expect, it } from "vitest";
import { membersAgentToolCatalog } from "../members/agent-tools.js";
import { InMemoryMemberRepo, InMemoryMemberSessionRepo } from "../members/repo.memory.js";
import { buildMembersRegistrations, type MembersToolDeps } from "../members/tool-registrations.js";
import { buildNewsletterRegistrations } from "../newsletter/tool-registrations.js";
import { newsletterHarness } from "../newsletter/__tests__/tool-registrations.harness.js";
import { runInAssistantHost } from "./assistant-host-approval.js";

const at = "2026-05-01T09:00:00.000Z";

function registrations() {
  const memberDeps = {
    catalog: membersAgentToolCatalog, hostReads: { readRef: () => "read member" }, mailTransport: undefined,
    authorize: async () => ({ allowed: true, reason: "test" }), workspaceId: "ws-1",
    clock: { nowMs: () => Date.parse(at) }, idGen: { newId: () => "new-id" },
    memberRepo: new InMemoryMemberRepo({}, { initialRows: [{ id: "m1", workspaceId: "ws-1", email: "m1@example.test", status: "active", createdAt: at, updatedAt: at, version: 1 }] }),
    memberSessionRepo: new InMemoryMemberSessionRepo(),
  } as unknown as MembersToolDeps;
  return [...buildMembersRegistrations(memberDeps), ...buildNewsletterRegistrations(newsletterHarness().deps)];
}

describe.each([
  ["members_delete", { memberId: "m1" }],
  ["members_disable", { memberId: "m1" }],
  ["members_enable", { memberId: "m1" }],
  ["newsletter_create_subscription", { listId: "list-1", subscriberId: "person-1" }],
  ["newsletter_import_subscriptions", { listId: "list-1", subscriberIds: ["person-1"] }],
])("%s in a host with no execution delegate", (toolId, input) => {
  it.each([[true, 1], [false, 0]])("host asks: %s shows %i card and never parks", async (hostAsks, count) => {
    const registration = registrations().find(row => row.descriptor.id === toolId)!;
    const outcome = await runInAssistantHost({ registration, input, hostAsks });
    expect(outcome.parked).toBe(false);
    expect(outcome.cards).toHaveLength(count);
  });
});
