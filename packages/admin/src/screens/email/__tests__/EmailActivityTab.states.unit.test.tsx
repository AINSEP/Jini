// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { renderWithAdminKit } from "../../../react/__tests__/render-with-admin-kit.js";
import { EmailActivityTab } from "../EmailActivityTab.js";
import type { EmailActivityController } from "../hooks/use-email-activity.hooks.js";

function controller({ moreError }: { moreError: string }): EmailActivityController {
  return {
    filter: {}, setFilter: vi.fn(), openId: null, detail: null, toggleDetail: vi.fn(), search: "", setSearch: vi.fn(),
    activity: { view: { kind: "loaded", data: { access: "full", items: [], nextCursor: null, empty: "none_recorded" } },
      loadingMore: false, moreError, loadMore: vi.fn(), reload: vi.fn() },
    suppressions: { view: { kind: "loaded", data: { items: [], nextCursor: null, empty: "none_recorded" } },
      loadingMore: false, moreError: null, loadMore: vi.fn(), reload: vi.fn() },
    removal: null, startRemoval: vi.fn(), setRemovalReason: vi.fn(), continueRemoval: vi.fn(), cancelRemoval: vi.fn(), removedNotice: null,
    feedback: { kind: "loaded", data: { available: false, providers: [] } },
    capture: { canClear: false, state: { kind: "idle" }, start: vi.fn(), confirm: vi.fn(), cancel: vi.fn() },
  };
}

it("keeps a paging failure visible when the refreshed page no longer has a next cursor", () => {
  renderWithAdminKit(<EmailActivityTab controller={controller({ moreError: "The next page could not be loaded." })} locale="en" />);
  const recent = within(screen.getByRole("region", { name: "Recent sends" }));
  expect(recent.getByText("The next page could not be loaded.")).toHaveClass("jini-field-error");
  expect(recent.getByText("No sends recorded yet.")).toBeInTheDocument();
  expect(recent.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
});
