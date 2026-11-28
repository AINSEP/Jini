// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { EmailApi, MailActivityItem, MailActivityPage } from "../email-api.types.js";
import { useCaptureClearFlow, useEmailActivity } from "../hooks/use-email-activity.hooks.js";
import { useLoad } from "../hooks/email-load.hooks.js";

class FakeApiError extends Error { readonly status = 500; }

function page({ id, outcome, nextCursor = null }: { id: string; outcome: string; nextCursor?: string | null }): MailActivityPage {
  const item: MailActivityItem = { id, recipient: "one@example.test", use: "test", outcome, lane: "transactional", providerId: "mail", errorCode: null, createdAt: "now", updatedAt: "now" };
  return { access: "full", items: [item], nextCursor, empty: null };
}

it("BUG J-B14: keeps the new activity filter's results when an older page arrives", async () => {
  let resolveOld!: (page: MailActivityPage) => void;
  const old = new Promise<MailActivityPage>(resolve => { resolveOld = resolve; });
  const listActivity = vi.fn<EmailApi["listActivity"]>(async ({ cursor, filter }) => {
    if (!cursor && filter.outcome === undefined) return page({ id: "old-a", outcome: "accepted", nextCursor: "next-a" });
    if (cursor === "next-a" && filter.outcome === undefined) return old;
    if (!cursor && filter.outcome === "delivered") return page({ id: "new", outcome: "delivered" });
    throw new Error("unexpected activity request");
  });
  const unexpected = async () => { throw new Error("unexpected mail operation"); };
  const api = {
    listActivity, getActivity: unexpected, removeSuppression: unexpected,
    listSuppressions: async () => ({ items: [], nextCursor: null, empty: "none_recorded" as const }),
    readFeedback: async () => ({ available: false, providers: [] }),
  };
  const { result } = renderHook(() => useEmailActivity({ api, ApiError: FakeApiError, useLoadHook: useLoad, useCaptureClearFlowHook: useCaptureClearFlow }, { debounceMs: 0 }));
  const ids = () => result.current.activity.view.kind === "loaded" ? result.current.activity.view.data.items.map(item => item.id) : [];
  await waitFor(() => expect(ids()).toEqual(["old-a"]));
  let loading!: Promise<void>;
  act(() => { loading = result.current.activity.loadMore(); });
  expect(listActivity).toHaveBeenLastCalledWith({ filter: { outcome: undefined, recipient: undefined }, cursor: "next-a" });
  act(() => result.current.setFilter({ outcome: "delivered" }));
  await waitFor(() => expect(ids()).toEqual(["new"]));
  await act(async () => { resolveOld(page({ id: "old-b", outcome: "accepted" })); await loading; });
  expect(ids()).toEqual(["new"]);
});
