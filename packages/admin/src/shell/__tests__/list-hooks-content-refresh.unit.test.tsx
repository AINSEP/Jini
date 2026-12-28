// @vitest-environment jsdom
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { act, renderHook, waitFor } from "../../__tests__/fetch-query-support.js";
import { useCommentQueue } from "../../comments/react/hooks/use-comment-queue.hooks.js";
import { useFormSubmissions } from "../../forms/react/hooks/use-form-submissions.hooks.js";
import { useFormsList } from "../../forms/react/hooks/use-forms-list.hooks.js";
import { useRedirects } from "../../redirects/react/hooks/use-redirects.hooks.js";
import { useCollectionEntries } from "../../screens/collections/hooks/use-collection-entries.hooks.js";
import { useCollections } from "../../screens/collections/hooks/use-collections.hooks.js";
import { useEmailTemplates } from "../../screens/email/hooks/use-email-templates.hooks.js";
import { useMenus } from "../../screens/menus/hooks/use-menus.hooks.js";
import { publishContentRefresh, resetContentRefreshBus } from "../lib/content-refresh-bus.js";

/**
 * @file A list must re-read after a change made elsewhere even when the host wires no events port:
 * each hook listens on the content refresh bus itself.
 */

afterEach(() => { cleanup(); resetContentRefreshBus(); });

/** Each hook under test with the list read it must repeat. Ports beyond that read are unused. */
const cases: readonly [string, (read: () => Promise<unknown>) => () => unknown, unknown][] = [
  ["form submissions", read => () => useFormSubmissions({ formId: "f1", port: { listFormSubmissions: read } as never }), { items: [], nextCursor: null }],
  ["forms", read => () => useFormsList({ port: { listFormDefinitions: read } as never, trash: {} as never, t: key => key }), []],
  ["redirects", read => () => useRedirects({ api: { listRedirects: read } as never }), []],
  ["comments", read => {
    const api = { listCommentsQueue: read } as never;
    return () => useCommentQueue({ api, scope: { workspaceId: "w", principalId: "p" } });
  }, { items: [], nextCursor: null }],
  ["menus", read => () => useMenus({ port: { listMenus: read } as never, t: key => key, kit: {} as never }), { menus: [] }],
  ["email templates", read => {
    const api = { listTemplates: read } as never;
    return () => useEmailTemplates({ api, ApiError: Error as never, open: () => {} });
  }, { templates: [], nextCursor: null }],
  ["collections", read => () => useCollections({ port: { listContentTypes: read } as never, locale: "en", t: ({ key }) => key, kit: {} as never, lifecycleFailureMessage: () => "" }), { items: [] }],
  ["collection entries", read => () => useCollectionEntries({ contentTypeKey: "books", port: { listContentTypes: async () => ({ items: [] }), listEntries: read } as never, locale: "en", t: ({ key }) => key, kit: {} as never }), { items: [] }],
];

describe("admin list hooks and the content refresh bus", () => {
  it.each(cases)("re-reads the %s list after a change made elsewhere", async (_name, hook, answer) => {
    const read = vi.fn(async () => answer);
    renderHook(hook(read));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));

    act(() => publishContentRefresh());

    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  });

  it("ignores a change to an unrelated resource", async () => {
    const read = vi.fn(async () => ({ items: [], nextCursor: null }));
    renderHook(() => useFormSubmissions({ formId: "f1", port: { listFormSubmissions: read } as never }));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));

    await act(async () => publishContentRefresh({ resources: ["taxonomy"] }));

    expect(read).toHaveBeenCalledTimes(1);
  });
});
