// @vitest-environment jsdom
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it } from "vitest";
import { FetchQueryProvider, useFetchQuery } from "@jini-ai/ui/fetch-query";
import { AdminKitProvider } from "../../../../react/kit.js";
import { fakeAdminKit } from "../../../../react/testing-kit.js";
import { slugRedirectPath } from "../../../../shell/lib/slug-redirect-path.js";
import type { AdminEntry } from "../../api/collections-api.types.js";
import type { CollectionsHostKit } from "../../collections-host-kit.js";
import { createDraftRowIdCounter } from "../../rules.js";
import { useCollectionEntryEditor } from "../use-collection-entry-editor.hooks.js";

it("BUG J-B12: opens the exact entry ID even when an earlier row matches its slug", async () => {
  const id = "12345678-1234-4234-8234-123456789abc";
  const target: AdminEntry = { id, slug: "target", title: "Exact ID", type: "recipe", status: "draft", workspaceId: "w", bodyJson: null, fieldsJson: {}, publishedAt: null, createdAt: "now", updatedAt: "now", version: 1 };
  const other: AdminEntry = { ...target, id: "12345678-1234-4234-8234-123456789abd", slug: id, title: "Slug match" };
  const unexpected = async () => { throw new Error("unexpected entry write"); };
  const kit: CollectionsHostKit = {
    translate: ({ key }) => key, isApiError: (_e): _e is never => false, describeApiError: ({ fallback }) => fallback,
    isVersionConflict: () => false, embedMarkerSnippet: () => "", nextDraftRowId: createDraftRowIdCounter(),
  };
  const adminKit = fakeAdminKit({ query: { useFetchQuery } });
  const wrapper = ({ children }: { children: ReactNode }) => <FetchQueryProvider><AdminKitProvider kit={adminKit}>{children}</AdminKitProvider></FetchQueryProvider>;
  const editor = { getJSON: () => ({}), commands: { setContent: () => {} } };
  const port = {
    listContentTypes: async () => ({ items: [{ workspaceId: "w", key: "recipe", label: "Recipe", fields: [], status: "active" as const, version: 1 }] }),
    listEntries: async ({ type }: { type?: string }) => {
      if (type !== "recipe") throw new Error("unexpected entry type");
      return { items: [other, target] };
    },
    updateEntry: unexpected, createEntry: unexpected, entryLifecycle: unexpected,
  };
  const { result } = renderHook(() => useCollectionEntryEditor({
    props: { contentTypeKey: "recipe", entryId: id }, port, kit, locale: "en", t: ({ key }) => key,
    navigate: () => {}, slugRedirectPath, useBodyEditor: () => editor, entryLifecycleFailureMessage: () => "Lifecycle failed", versionConflictMessage: "Version conflict",
  }), { wrapper });
  await waitFor(() => expect(result.current.entry).not.toBeNull());
  expect({ entryId: result.current.entry?.id, title: result.current.title }).toEqual({ entryId: id, title: "Exact ID" });
});
