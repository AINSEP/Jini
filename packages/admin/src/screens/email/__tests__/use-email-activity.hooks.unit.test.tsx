// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { MailActivityDetail, MailActivityItem, MailActivityPage, MailSuppressionEntry, MailSuppressionRemovalPlan } from "../email-api.types.js";
import { deferred } from "../../../widgets/__tests__/fixtures/controller-harness.js";
import { useLoad } from "../hooks/email-load.hooks.js";
import { useCaptureClearFlow, useEmailActivity } from "../hooks/use-email-activity.hooks.js";

class ApiError extends Error {
  readonly status: number;
  constructor({ status, message }: { status: number; message: string }) { super(message); this.status = status; }
}
type ActivityApi = Parameters<typeof useEmailActivity>[0]["api"];
const item: MailActivityItem = { id: "send-a", recipient: "a@example.test", use: "test", outcome: "failed", lane: "transactional", providerId: "relay", errorCode: null, createdAt: "2026-11-20T00:00:00Z", updatedAt: "2026-11-20T00:00:00Z" };
const entry: MailSuppressionEntry = { address: "a@example.test", scope: "bulk", reason: "bounced", createdAt: item.createdAt, revision: "s1" };
const plan: MailSuppressionRemovalPlan = { address: entry.address, scope: entry.scope, reason: "Verified", suppressionReason: entry.reason, suppressedAt: entry.createdAt, revision: "review-7", warnings: ["Mail can resume."] };
const page: MailActivityPage = { items: [item], nextCursor: null, empty: null, access: "full" };

function apiWith(overrides: Partial<ActivityApi>): ActivityApi {
  return {
    listActivity: async () => page, getActivity: async ({ id }) => { throw new Error(`Unexpected detail request: ${id}`); },
    listSuppressions: async () => ({ items: [entry], nextCursor: null, empty: null }),
    removeSuppression: async ({ address }) => { throw new Error(`Unexpected suppression removal: ${address}`); },
    readFeedback: async () => ({ available: false, providers: [] }), ...overrides,
  };
}
function mount(api: ActivityApi) {
  return renderHook(() => useEmailActivity({ api, ApiError, useLoadHook: useLoad, useCaptureClearFlowHook: useCaptureClearFlow }, { debounceMs: 0 }));
}

it("does not page before loading or without a next cursor", async () => {
  const initial = deferred<MailActivityPage>();
  const listActivity = vi.fn<ActivityApi["listActivity"]>(() => initial.promise);
  const { result } = mount(apiWith({ listActivity }));
  await act(() => result.current.activity.loadMore());
  expect(listActivity.mock.calls).toEqual([[{ filter: { outcome: undefined, recipient: undefined } }]]);
  await act(async () => { initial.resolve(page); });
  await act(() => result.current.activity.loadMore());
  expect(result.current.activity.view).toEqual({ kind: "loaded", data: page });
  expect(listActivity).toHaveBeenCalledTimes(1);
});

it("ignores an old page failure after a filter change without marking the new list as failed", async () => {
  const older = deferred<MailActivityPage>();
  const filtered = { ...page, items: [{ ...item, id: "new-send", outcome: "delivered" }] };
  const listActivity = vi.fn<ActivityApi["listActivity"]>(async ({ filter, cursor }) => {
    if (cursor === "next-old") return older.promise;
    return filter.outcome === "delivered" ? filtered : { ...page, nextCursor: "next-old" };
  });
  const { result } = mount(apiWith({ listActivity }));
  await waitFor(() => expect(result.current.activity.view.kind).toBe("loaded"));
  let pending!: Promise<void>;
  act(() => { pending = result.current.activity.loadMore(); });
  expect(result.current.activity.loadingMore).toBe(true);
  act(() => result.current.setFilter({ outcome: "delivered" }));
  await waitFor(() => expect(result.current.activity.view).toEqual({ kind: "loaded", data: filtered }));
  await act(async () => { older.reject(new ApiError({ status: 503, message: "Obsolete page failed" })); await pending; });
  expect(result.current.activity.view).toEqual({ kind: "loaded", data: filtered });
  expect(result.current.activity.moreError).toBeNull();
  expect(result.current.activity.loadingMore).toBe(false);
  expect(listActivity.mock.calls).toEqual([
    [{ filter: { outcome: undefined, recipient: undefined } }],
    [{ filter: { outcome: undefined, recipient: undefined }, cursor: "next-old" }],
    [{ filter: { outcome: "delivered", recipient: undefined } }],
  ]);
});

it("keeps the chosen send detail after an older detail request fails and reports current safe errors", async () => {
  const older = deferred<MailActivityDetail>();
  const current = { activity: { ...item, id: "send-b", recipient: "b@example.test" }, feedback: [] };
  const getActivity = vi.fn<ActivityApi["getActivity"]>(async ({ id }) => {
    if (id === "send-a") return older.promise;
    if (id === "send-b") return current;
    throw new ApiError({ status: 503, message: "This send is unavailable" });
  });
  const { result } = mount(apiWith({ getActivity }));
  act(() => result.current.toggleDetail("send-a"));
  await act(async () => { result.current.toggleDetail("send-b"); });
  await act(async () => { older.reject(new ApiError({ status: 403, message: "Old refusal" })); });
  expect(result.current.openId).toBe("send-b");
  expect(result.current.detail).toEqual({ kind: "loaded", data: current });
  await act(async () => { result.current.toggleDetail("send-c"); });
  expect(result.current.detail).toEqual({ kind: "error", message: "This send is unavailable" });
  expect(getActivity.mock.calls).toEqual([[{ id: "send-a" }], [{ id: "send-b" }], [{ id: "send-c" }]]);
});

it("ignores an absent removal, preserves the confirmed plan against reason edits, and reports a confirm failure", async () => {
  const confirmation = deferred<Awaited<ReturnType<ActivityApi["removeSuppression"]>>>();
  const removeSuppression = vi.fn<ActivityApi["removeSuppression"]>().mockResolvedValueOnce({ removed: false, confirmationRequired: true, plan }).mockReturnValueOnce(confirmation.promise);
  const { result } = mount(apiWith({ removeSuppression }));
  act(() => result.current.setRemovalReason("Nothing open"));
  await act(() => result.current.continueRemoval());
  expect(result.current.removal).toBeNull();
  expect(removeSuppression.mock.calls).toEqual([]);
  act(() => result.current.startRemoval(entry));
  act(() => result.current.setRemovalReason(" Verified "));
  await act(() => result.current.continueRemoval());
  act(() => result.current.setRemovalReason("Must not replace the reviewed reason"));
  expect(result.current.removal).toEqual({ kind: "confirm", entry, plan, pending: false, error: null });
  let pending!: Promise<void>;
  act(() => { pending = result.current.continueRemoval(); });
  await act(() => result.current.continueRemoval());
  expect(result.current.removal).toMatchObject({ kind: "confirm", pending: true });
  await act(async () => { confirmation.reject(new ApiError({ status: 409, message: "Reviewed block changed" })); await pending; });
  expect(result.current.removal).toEqual({ kind: "confirm", entry, plan, pending: false, error: "Reviewed block changed" });
  expect(result.current.removedNotice).toBeNull();
  expect(removeSuppression.mock.calls).toEqual([
    [{ address: "a@example.test", scope: "bulk", reason: "Verified" }],
    [{ address: "a@example.test", scope: "bulk", reason: "Verified" }, { confirm: { revision: "review-7" } }],
  ]);
});

it("closes the removal prompt when the server returns no plan and does not claim an unblock", async () => {
  const removeSuppression = vi.fn<ActivityApi["removeSuppression"]>(async () => ({ removed: false }));
  const listSuppressions = vi.fn<ActivityApi["listSuppressions"]>(async () => ({ items: [entry], nextCursor: null, empty: null }));
  const { result } = mount(apiWith({ removeSuppression, listSuppressions }));
  await waitFor(() => expect(result.current.suppressions.view.kind).toBe("loaded"));
  act(() => result.current.startRemoval(entry));
  act(() => result.current.setRemovalReason(" Verified "));
  await act(() => result.current.continueRemoval());
  expect(result.current.removal).toBeNull();
  expect(result.current.removedNotice).toBeNull();
  expect(listSuppressions).toHaveBeenCalledTimes(1);
  expect(removeSuppression.mock.calls).toEqual([[{ address: "a@example.test", scope: "bulk", reason: "Verified" }]]);
});

it("waits 350 ms of quiet before committing the default recipient and suppression searches", async () => {
  vi.useFakeTimers();
  try {
    const listActivity = vi.fn<ActivityApi["listActivity"]>(async () => page);
    const listSuppressions = vi.fn<ActivityApi["listSuppressions"]>(async () => ({ items: [entry], nextCursor: null, empty: null }));
    const api = apiWith({ listActivity, listSuppressions });
    const { result, unmount } = renderHook(() => useEmailActivity({ api, ApiError, useLoadHook: useLoad, useCaptureClearFlowHook: useCaptureClearFlow }));
    try {
      await act(async () => {});
      act(() => { result.current.setFilter({ recipient: "  b@example.test  " }); result.current.setSearch("  bounce  "); });
      await act(async () => { await vi.advanceTimersByTimeAsync(349); });
      expect(listActivity.mock.calls).toEqual([[{ filter: { outcome: undefined, recipient: undefined } }]]);
      expect(listSuppressions.mock.calls).toEqual([[{ search: undefined }]]);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(listActivity.mock.calls).toEqual([
        [{ filter: { outcome: undefined, recipient: undefined } }],
        [{ filter: { outcome: undefined, recipient: "b@example.test" } }],
      ]);
      expect(listSuppressions.mock.calls).toEqual([[{ search: undefined }], [{ search: "bounce" }]]);
      expect(result.current.activity.view).toEqual({ kind: "loaded", data: page });
    } finally { unmount(); }
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("loads the next suppression cursor and appends its returned addresses", async () => {
  const extra = { ...entry, address: "another@example.test", revision: "s2" };
  const listSuppressions = vi.fn<ActivityApi["listSuppressions"]>(async ({ cursor }) => cursor
    ? { items: [extra], nextCursor: null, empty: null }
    : { items: [entry], nextCursor: "blocked-next", empty: null });
  const { result } = mount(apiWith({ listSuppressions }));
  await waitFor(() => expect(result.current.suppressions.view.kind).toBe("loaded"));
  await act(() => result.current.suppressions.loadMore());
  expect(result.current.suppressions.view).toEqual({ kind: "loaded", data: { items: [entry, extra], nextCursor: null, empty: null } });
  expect(listSuppressions.mock.calls).toEqual([[{ search: undefined }], [{ search: undefined, cursor: "blocked-next" }]]);
});
