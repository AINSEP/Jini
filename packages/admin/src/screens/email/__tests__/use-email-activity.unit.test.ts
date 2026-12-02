// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { EmailApi, MailActivityPage, MailSuppressionEntry } from "../email-api.types.js";
import { useLoad } from "../hooks/email-load.hooks.js";
import { useCaptureClearFlow, useEmailActivity } from "../hooks/use-email-activity.hooks.js";

class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
type Api = Parameters<typeof useEmailActivity>[0]["api"];
const blocked: MailSuppressionEntry = { address: "blocked@example.test", scope: "bulk", reason: "bounced", revision: "row-8", createdAt: "2026-11-24T10:00:00Z" };
function activityApi(required: Partial<Api>): Api {
  return {
    listActivity: async () => ({ access: "full", items: [], nextCursor: null, empty: "none_recorded" }),
    getActivity: async () => { throw new Error("Unexpected detail request"); },
    listSuppressions: async () => ({ items: [blocked], nextCursor: null, empty: null }),
    removeSuppression: async () => { throw new Error("Unexpected suppression write"); },
    readFeedback: async () => ({ available: false, providers: [] }), ...required,
  };
}
const hooks = { ApiError, useLoadHook: useLoad, useCaptureClearFlowHook: useCaptureClearFlow };

it("preserves a refused suppression confirmation for retry, then reloads the committed removal", async () => {
  let entries = [blocked];
  const reason = "Owner verified address";
  const plan = { address: blocked.address, scope: blocked.scope, reason, suppressionReason: blocked.reason, suppressedAt: blocked.createdAt, revision: "plan-9", warnings: [] };
  const removeSuppression = vi.fn<EmailApi["removeSuppression"]>()
    .mockResolvedValueOnce({ removed: false, confirmationRequired: true, plan })
    .mockRejectedValueOnce(new ApiError(409, "Block changed; review again."))
    .mockImplementationOnce(async () => { entries = []; return { removed: true }; });
  const api = activityApi({ removeSuppression, listSuppressions: async () => ({ items: [...entries], nextCursor: null, empty: null }) });
  const { result } = renderHook(() => useEmailActivity({ api, ...hooks }));
  act(() => result.current.startRemoval(blocked));
  act(() => result.current.setRemovalReason(reason));
  await act(() => result.current.continueRemoval());
  await act(() => result.current.continueRemoval());
  expect(result.current.removal).toEqual({ kind: "confirm", entry: blocked, plan, pending: false, error: "Block changed; review again." });
  expect(result.current.removedNotice).toBeNull();
  expect((await api.listSuppressions({})).items).toEqual([blocked]);
  await act(() => result.current.continueRemoval());
  await waitFor(() => expect(result.current.suppressions.view).toEqual({ kind: "loaded", data: { items: [], nextCursor: null, empty: null } }));
  expect(result.current.removal).toBeNull();
  expect(result.current.removedNotice).toBe("blocked@example.test");
  expect(removeSuppression.mock.calls).toEqual([
    [{ address: "blocked@example.test", scope: "bulk", reason }],
    [{ address: "blocked@example.test", scope: "bulk", reason }, { confirm: { revision: "plan-9" } }],
    [{ address: "blocked@example.test", scope: "bulk", reason }, { confirm: { revision: "plan-9" } }],
  ]);
});

it("uses a 350 ms default debounce for a trimmed recipient and cancels the superseded timer", async () => {
  const listActivity = vi.fn<EmailApi["listActivity"]>(async () => ({ access: "full", items: [], nextCursor: null, empty: "none_recorded" }));
  const api = activityApi({ listActivity });
  vi.useFakeTimers();
  const { result, unmount } = renderHook(() => useEmailActivity({ api, ...hooks }));
  try {
    await act(async () => { await Promise.resolve(); });
    expect(listActivity.mock.calls).toEqual([[{ filter: { outcome: undefined, recipient: undefined } }]]);
    act(() => result.current.setFilter({ recipient: " stale@example.test " }));
    act(() => vi.advanceTimersByTime(200));
    act(() => result.current.setFilter({ recipient: " final@example.test " }));
    act(() => vi.advanceTimersByTime(349));
    expect(listActivity.mock.calls).toEqual([[{ filter: { outcome: undefined, recipient: undefined } }]]);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(listActivity.mock.calls).toEqual([
      [{ filter: { outcome: undefined, recipient: undefined } }], [{ filter: { outcome: undefined, recipient: "final@example.test" } }],
    ]);
    expect(result.current.activity.view).toEqual({ kind: "loaded", data: { access: "full", items: [], nextCursor: null, empty: "none_recorded" } });
  } finally { unmount(); vi.useRealTimers(); }
});

it("drops a superseded page failure without replacing the current list or showing a stale error", async () => {
  let reject!: (error: Error) => void;
  const oldPage = new Promise<MailActivityPage>((_resolve, fail) => { reject = fail; });
  const listActivity = vi.fn<EmailApi["listActivity"]>(async ({ cursor, filter }) => {
    if (cursor === "older-page") return oldPage;
    return { access: "full", items: [], nextCursor: filter.outcome ? null : "older-page", empty: "no_matches" };
  });
  const api = activityApi({ listActivity });
  const { result } = renderHook(() => useEmailActivity({ api, ...hooks }, { debounceMs: 0 }));
  await waitFor(() => expect(result.current.activity.view.kind).toBe("loaded"));
  let loading!: Promise<void>;
  act(() => { loading = result.current.activity.loadMore(); });
  act(() => result.current.setFilter({ outcome: "failed" }));
  const latest = { kind: "loaded", data: { access: "full", items: [], nextCursor: null, empty: "no_matches" } };
  await waitFor(() => expect(result.current.activity.view).toEqual(latest));
  await act(async () => { reject(new ApiError(503, "Stale page unavailable")); await loading; });
  expect(result.current.activity.view).toEqual(latest);
  expect(result.current.activity.moreError).toBeNull();
  expect(result.current.activity.loadingMore).toBe(false);
  expect(listActivity.mock.calls).toEqual([
    [{ filter: { outcome: undefined, recipient: undefined } }],
    [{ filter: { outcome: undefined, recipient: undefined }, cursor: "older-page" }],
    [{ filter: { outcome: "failed", recipient: undefined } }],
  ]);
});
