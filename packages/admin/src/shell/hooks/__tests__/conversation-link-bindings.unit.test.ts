import { describe, expect, it, vi } from "vitest";
import { createConversationLinkBuilder, createOwnedConversationLookup } from "../use-conversation-deep-link.js";

describe("conversation link host bindings", () => {
  it("encodes a conversation id as one query value under the injected route and key", () => {
    const useLink = createConversationLinkBuilder({ routePath: "/messages", queryKey: "thread id" });
    const href = useLink({}, {}).hrefFor({ conversationId: "work/7?x=1&tab=chat" });
    expect(href).toBe("/messages?thread%20id=work%2F7%3Fx%3D1%26tab%3Dchat");
  });

  it("admits only exact ids from the current owner-scoped list", async () => {
    const listConversations = vi.fn(async () => [{ id: "work-17-archive" }, { id: "work-22" }]);
    const lookup = createOwnedConversationLookup({ listConversations });
    await expect(lookup({ id: "work-22" })).resolves.toBe(true);
    await expect(lookup({ id: "work-17" })).resolves.toBe(false);
    listConversations.mockResolvedValue([]);
    await expect(lookup({ id: "work-22" })).resolves.toBe(false);
    expect(listConversations).toHaveBeenCalledTimes(3);
    expect(listConversations).toHaveBeenLastCalledWith({}, {});
  });

  it("propagates transient lookup failures instead of reporting absence", async () => {
    const failure = new Error("unavailable");
    const lookup = createOwnedConversationLookup({ listConversations: vi.fn().mockRejectedValue(failure) });
    await expect(lookup({ id: "owned" })).rejects.toBe(failure);
  });
});
