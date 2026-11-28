// @vitest-environment jsdom
import { useMemo } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { applySavedPage, applySaveFailure, writePage, PageBodyWriteError } from "@jini-ai/cms/react/pages/hooks/page-editor-save";
import { useDirtyGuard, useSettlementGeneration } from "@jini-ai/ui/panel-kit";
import { bindPageEditorHooks, type PageEditorDependencies } from "../hooks/use-page-editor.hooks.js";
import { useEditorHtmlJump } from "../hooks/use-editor-html-jump.hooks.js";
import { useInteractiveEditorFlush } from "../hooks/use-interactive-flush.hooks.js";
import { useExternalEntryRefresh } from "../../shell/hooks/use-external-entry-refresh.hooks.js";
import { unchangedSaveHandlers } from "../../shell/lib/unchanged-save-warning.js";
import { editorTemplateOptions } from "../../shell/lib/editor-template-options.rules.js";
import { slugRedirectPath } from "../../shell/lib/slug-redirect-path.js";
import { createEmbedPlaceholderDescriber } from "../lib/embed-placeholder.js";
import { prettifyHtml } from "../lib/prettify-html.js";
import {
  buildPageAutosaveDraft, buildPageSavePlan, pageAcceptsHtmlBody, pageDirtyGuardBaseline, pageEditableHtml,
  pagePartialSaveMessage, pagePreviewFormTarget, pageRefreshMayHaveUnsavedEdits, pageSaveSuccessMessage, pageUnchangedSaveMessage,
} from "../page-editor-rules.js";
import type { AdminPost } from "../../posts/api/posts-api.types.js";

function editorBinding() {
  let saved: AdminPost = { id: "page-a", workspaceId: "w", kind: "page", title: "Page", slug: "page", status: "draft",
    bodyFormat: "html", bodyHtml: "<p>saved</p>", bodyJson: {}, updatedAt: "2026-11-01T00:00:00Z", version: 3 };
  const unexpected = async () => { throw new Error("unexpected editor operation"); };
  const port: PageEditorDependencies["port"] = {
    getPage: async () => ({ post: saved }),
    getPresentation: async () => ({ activeThemeTemplates: [], activeThemeId: "theme", activeThemeApiVersion: undefined, activeThemeTier: null }),
    updatePost: async ({ patch }) => ({ post: saved = { ...saved, ...patch, version: saved.version + 1 } }),
    updatePageHtml: async ({ html }) => ({ post: saved = { ...saved, bodyHtml: html, version: saved.version + 1 } }),
    deletePage: unexpected, templatePreviewUrl: ({ id }) => `/preview/${id}`,
    putAutosave: unexpected, getAutosave: async () => ({ autosave: null }), discardAutosave: unexpected,
  };
  const hooks: PageEditorDependencies["hooks"] = {
    useCachedLoader: ({ fetch }) => useMemo(() => ({ load: (options?: { fetch: typeof fetch }) => (options?.fetch ?? fetch)() }), [fetch]),
    useInvalidate: () => () => {}, useFetchMutation: ({ run }) => ({ mutate: run }), useLocaleHook: () => "en",
    useDevicePreviewDevice: () => ({ device: "desktop", setDevice: () => {} }), usePreviewPaneWidth: () => ({ frameRef: () => {}, paneWidth: 900 }),
    useDirtyGuard, useSettlementGeneration, useAgentScreenEntry: () => {}, useExternalEntryRefresh, useContentRefreshSubscription: () => {},
    useStandingDraftAutosave: () => ({ recoverableDraft: null, staleBasis: null, dismissRecoverable: () => {}, scheduleAutosave: () => {},
      clearStandingDraft: async () => ({ discarded: true }), supersedeBasis: () => {}, preserveFailedSave: () => {} }),
    useWiredInteractiveEditorFlush: ({ setHtml }) => useInteractiveEditorFlush({ setHtml, isEditorSourceError: () => false,
      normalizeEmbedMarkerQuoting: ({ html }) => html, logger: { warn: () => {} } }),
    useWiredEditorHtmlJump: (required, optional) => useEditorHtmlJump({ ...required, findEditorBlockOpening: () => undefined }, optional),
    useThemeCanvasStyling: () => ({ status: "ready", styling: {} }),
  };
  const deps = {
    port, themeCanvasPort: { fetchThemeTokens: async () => ({}), fetchTemplateMarkup: async () => "", warmStylesheet: async () => {} },
    navigate: vi.fn(), t: ({ key }: { key: string }) => key, HOME_PAGE_HANDLE: "home", PAGES_RESOURCE: "pages",
    pageAdminPath: ({ slug }: { slug: string }) => `/pages/${slug}`, resolveCanvasTemplateChoice: ({ templateChoice }: { templateChoice: string | null }) => templateChoice, isDevMode: false,
    parseEmbedMarkerConfig: () => ({ problem: "none" }), embedMarkerTarget: () => undefined,
    prettifyHtml, unchangedSaveHandlers, pageDirtyGuardBaseline, pageRefreshMayHaveUnsavedEdits, pageEditableHtml, pageAcceptsHtmlBody,
    createEmbedPlaceholderDescriber, slugRedirectPath, editorTemplateOptions, pagePreviewFormTarget, buildPageAutosaveDraft, buildPageSavePlan,
    pagePartialSaveMessage, pageSaveSuccessMessage, pageUnchangedSaveMessage, writePage, applySavedPage, applySaveFailure,
    PageBodyWriteError, readVersionConflict: () => null, isUnexpectedServerFailure: () => false, setTimeout, clearTimeout, document, window,
  } satisfies Omit<PageEditorDependencies, "locale" | "hooks">;
  return { ...bindPageEditorHooks({ hooks, deps }), port };
}

test("BUG J-B10: saves preflushed HTML even if the canvas detaches", async () => {
  const { useWiredPageEditor, port } = editorBinding();
  const { result } = renderHook(() => useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(result.current.page?.bodyHtml).toBe("<p>saved</p>"));
  act(() => result.current.setView("interactive"));
  let finishFlush!: (html: string) => void;
  const pending = new Promise<string>(resolve => { finishFlush = resolve; });
  const flush = vi.fn(() => pending);
  result.current.interactiveEditorRef.current = { flush };
  expect(result.current.dirty).toBe(false);
  await act(async () => {
    result.current.onSave();
    await Promise.resolve();
    expect(flush).toHaveBeenCalledTimes(1);
    // The in-flight browser edit can still finish, but there is no mounted canvas to flush again.
    result.current.interactiveEditorRef.current = null;
    finishFlush("<p>canvas edit</p>");
  });
  expect((await port.getPage({ routeSlug: "page" })).post.bodyHtml).toBe("<p>canvas edit</p>");
});
