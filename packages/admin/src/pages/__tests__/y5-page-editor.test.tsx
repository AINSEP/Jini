// @vitest-environment jsdom
import { writePage, PageBodyWriteError } from "@jini-ai/cms/react/pages/hooks/page-editor-save";
import { derivePostSlugBase, isAutomaticPostSlug } from "@jini-ai/cms/posts/slug";
import { AdminApiError } from "@jini-ai/core/admin-runtime";
import type { ReactNode, ComponentProps } from "react";
import userEvent from "@testing-library/user-event";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach } from "vitest";
import { PagePreview } from "../PageEditorPreview.js";
import { PageAutosaveStaleBanner, PageEditorNotices, PageVersionConflictBanner } from "../PageEditorNotices.js";
import {
  PAGE_PREVIEW_IFRAME_SANDBOX, THEME_DEFAULT_SENTINEL,
  pageAutosaveStaleBasisMessage, pageVersionConflictMessage, pageDirtyGuardBaseline,
  pageRefreshMayHaveUnsavedEdits, pageEditableHtml, pageAcceptsHtmlBody,
  pagePreviewFormTarget, buildPageAutosaveDraft, buildPageSavePlan, pagePartialSaveMessage,
  pageSaveSuccessMessage, pageUnchangedSaveMessage, pickerValueToChoice,
} from "../page-editor-rules.js";
import { pagePreviewYoutubeIds } from "../lib/page-preview-youtube.js";
import { isProtectedEmbedElement, createEmbedPlaceholderDescriber } from "../lib/embed-placeholder.js";
import { prettifyHtml } from "../lib/prettify-html.js";
import { DEVICE_PREVIEW_WIDTHS } from "../../shell/components/DevicePreview/DevicePreview.hooks.js";
import { DevicePreviewFrame } from "../../shell/components/DevicePreview/DevicePreviewFrame.js";
import { unchangedSaveHandlers } from "../../shell/lib/unchanged-save-warning.js";
import { slugRedirectPath } from "../../shell/lib/slug-redirect-path.js";
import { editorTemplateOptions } from "../../shell/lib/editor-template-options.rules.js";
import { expect, test, vi } from "vitest";
import { createPageRouteRules } from "../page-route-rules.js";
import { resolveTabBarTabIndex, useTabBarKeyboard } from "@jini-ai/ui/tab-strip";
import { PageEditorHeader, PageEditorActions, PageEditorToolbarEnd } from "../PageEditorChrome.js";

afterEach(cleanup);

test("root alias and real home collision keep distinct admin editor paths", () => {
  const rules = createPageRouteRules({ deps: { THEME_DEFAULT_SENTINEL, routeBase: "/pages", rootAlias: "home", shellNames: ["pages-default.html", "page-shell.html"], actions: { details: { key: "details", label: "Details" }, edit: { key: "edit", label: "Edit" } } } });
  expect(rules.pageAdminPath({ id: "root-id", slug: "/" })).toBe("/pages/home");
  expect(rules.pageAdminPath({ id: "home-id", slug: "home" })).toBe("/pages/home-id");
  expect(rules.pageAdminPath({ id: "ordinary-id", slug: "ordinary" })).toBe("/pages/ordinary");
  expect(rules.pagePickerValue({ templateChoice: null, availableTemplates: ["page-shell.html", "pages-default.html"] })).toBe("pages-default.html");
  expect(rules.pagePickerValue({ templateChoice: "", availableTemplates: [] })).toBe("");
  const custom = createPageRouteRules({ deps: { THEME_DEFAULT_SENTINEL: "host-default", routeBase: "/pages", rootAlias: "home", shellNames: [], actions: { details: { key: "details", label: "Details" }, edit: { key: "edit", label: "Edit" } } } });
  expect(custom.pagePickerValue({ templateChoice: null, availableTemplates: [] })).toBe("host-default");
  const handlers = { onOpenDetails: vi.fn(), onEdit: vi.fn() };
  const menu = rules.themePageRowMenuItems({ row: { pageId: "theme-page" }, handlers, t: key => key });
  menu[0]!.onSelect?.();
  menu[1]!.onSelect?.();
  expect(handlers.onOpenDetails).toHaveBeenCalledWith("theme-page");
  expect(handlers.onEdit).toHaveBeenCalledWith({ pageId: "theme-page" });
});

test("preview keeps draft HTML in the hidden POST form across refresh remounts and uses the saved GET identity", () => {
  const readYoutubeIds = vi.fn(pagePreviewYoutubeIds);
  const base = {
    html: '<p>unsaved</p><iframe src="https://www.youtube.com/embed/authored"></iframe>', width: 390, slug: "page", version: 1, status: "draft" as "draft" | "published", dirty: true, contentDirty: true,
    templatePreviewUrl: "/preview", previewFormRef: () => {}, previewFormTarget: "pending-page", frameRef: () => {}, paneWidth: 400,
    expanded: false, onToggleExpanded: () => {}, onFrameLoad: vi.fn(), pageId: "id", templateChoice: null,
    t: (key: string) => key,
    kit: { DevicePreviewFrame: ({ children }: { children: ReactNode }) => <div>{children}</div> },
    deps: { videoLink: ({ id }: { id: string }) => `https://www.youtube.com/watch?v=${id}`, pagePreviewYoutubeIds: readYoutubeIds, previewIframeSandbox: "allow-scripts" },
  };
  let revision = 1;
  const hooks = {
    usePreviewEmbedIds: () => ["video", "video"],
    useThemePreviewFrameHook: ({ canShowLiveSite }: { canShowLiveSite: boolean }) => ({ canShowLiveSite, revision, liveUrl: `/preview?r=${revision}`, templateUrl: `/preview?r=${revision}` }),
  };
  const mounted = render(<PagePreview {...base} hooks={hooks} />);
  const first = screen.getByTitle("Page preview");
  expect(first.getAttribute("sandbox")).toBe("allow-scripts");
  expect(first.getAttribute("referrerpolicy")).toBe("no-referrer");
  expect(first.getAttribute("src")).toBeNull();
  expect(first.getAttribute("name")).toBe("pending-page");
  fireEvent.load(first);
  expect(base.onFrameLoad).toHaveBeenCalledExactlyOnceWith(first);
  expect(mounted.container.querySelector("form")?.getAttribute("method")).toBe("post");
  expect(mounted.container.querySelector("form")?.getAttribute("target")).toBe("pending-page");
  expect(mounted.container.querySelector("form")?.getAttribute("action")).toBe("/preview?r=1");
  expect(mounted.container.querySelector("input[name=bodyHtml]")?.getAttribute("value")).toBe(base.html);
  expect(screen.getAllByText("Watch on YouTube")).toHaveLength(2);
  expect(readYoutubeIds).toHaveBeenCalledWith({ html: base.html, bodyJson: undefined });
  expect(screen.getAllByRole("link").map(link => link.getAttribute("href"))).toEqual([
    "https://www.youtube.com/watch?v=authored", "https://www.youtube.com/watch?v=video",
  ]);
  revision = 2;
  mounted.rerender(<PagePreview {...base} hooks={hooks} />);
  const refreshed = screen.getByTitle("Page preview");
  expect(refreshed).not.toBe(first);
  expect(refreshed.getAttribute("name")).toBe("pending-page");
  expect(mounted.container.querySelector("form")?.getAttribute("target")).toBe("pending-page");
  expect(mounted.container.querySelector("form")?.getAttribute("action")).toBe("/preview?r=2");
  expect(mounted.container.querySelector("input[name=bodyHtml]")?.getAttribute("value")).toBe(base.html);
  mounted.rerender(<PagePreview {...base} hooks={hooks} status="published" dirty={false} />);
  const live = screen.getByTitle("Page preview");
  expect(live.getAttribute("src")).toBe("/preview?r=2");
  expect(live.getAttribute("sandbox")).toBe("allow-scripts");
  expect(mounted.container.querySelector("form")).toBeNull();
  fireEvent.load(live);
  expect(base.onFrameLoad).toHaveBeenLastCalledWith(live);
  mounted.rerender(<PagePreview {...base} hooks={hooks} status="published" dirty={false} version={2} />);
  expect(screen.getByTitle("Page preview")).not.toBe(live);
});

test("metadata conflict prevents the body write and partial HTML failure preserves the saved metadata row", async () => {
  const plan = { canSaveHtml: true, statusToWrite: "draft" as const, updatePostPayload: { title: "Page", slug: "page", status: "draft" as const, templateChoice: null, expectedVersion: 3 } };
  const conflict = new Error("version conflict");
  const updatePageHtml = vi.fn(async () => ({ post: { slug: "page", status: "draft" as const, version: 5 } }));
  await expect(writePage({ port: { updatePost: async () => { throw conflict; }, updatePageHtml }, pageId: "page-id", plan, html: "<p>draft</p>" })).rejects.toBe(conflict);
  expect(updatePageHtml).not.toHaveBeenCalled();
  const savedRow = { slug: "page", status: "draft" as const, version: 4 };
  const bodyFailure = new Error("body failed");
  const events: string[] = [];
  const pending = writePage({ port: {
    updatePost: async () => { events.push("metadata"); return { post: savedRow }; },
    updatePageHtml: async required => { events.push("body"); expect(required.expectedVersion).toBe(4); throw bodyFailure; },
  }, pageId: "page-id", plan, html: "<p>draft</p>" });
  await expect(pending).rejects.toBeInstanceOf(PageBodyWriteError);
  await expect(pending).rejects.toMatchObject({ savedRow, reason: bodyFailure });
  expect(events).toEqual(["metadata", "body"]);
});

import { useMemo, useState } from "react";
import { act, fireEvent, renderHook, waitFor } from "@testing-library/react";
import { bindPageEditorHooks, type PageEditorDependencies, type PageEditorController } from "../hooks/use-page-editor.hooks.js";
import { bindPageEditor, type PageEditorProps } from "../PageEditor.js";
import { applySavedPage, applySaveFailure } from "@jini-ai/cms/react/pages/hooks/page-editor-save";
import { pageEditorSurface } from "@jini-ai/cms/react/pages/page-editor-rules";
import { useDirtyGuard, useSettlementGeneration } from "@jini-ai/ui/panel-kit";
import { useInteractiveEditorFlush } from "../hooks/use-interactive-flush.hooks.js";
import { useEditorHtmlJump } from "../hooks/use-editor-html-jump.hooks.js";
import { useExternalEntryRefresh } from "../../shell/hooks/use-external-entry-refresh.hooks.js";
import { agentHandle } from "@jini-ai/core/agent-handles";
import type { AdminPost } from "../../posts/api/posts-api.types.js";
import { createPageEditorTranslator } from "../page-editor-i18n.js";

const editorPage: AdminPost = {
  id: "page-id", workspaceId: "workspace", kind: "page", title: "Page", slug: "page", status: "draft",
  bodyFormat: "html", bodyHtml: "<p>saved</p>", bodyJson: {}, updatedAt: "2026-11-25T00:00:00Z", version: 3,
};

function editorBinding({ page = editorPage }: { page?: AdminPost } = {}) {
  let saved = page;
  let refresh: () => void = () => {};
  const scheduleAutosave = vi.fn();
  const readVersionConflict: PageEditorDependencies["readVersionConflict"] = () => null;
  const port: PageEditorDependencies["port"] = {
    getPage: vi.fn(async () => ({ post: saved })),
    getPresentation: async () => ({ activeThemeTemplates: [], activeThemeId: "theme", activeThemeApiVersion: undefined, activeThemeTier: null }),
    updatePost: vi.fn(async ({ patch }) => ({ post: saved = { ...saved, ...patch, version: saved.version + 1 } })),
    updatePageHtml: vi.fn(async ({ html }) => ({ post: saved = { ...saved, bodyHtml: html, bodyFormat: "html", version: saved.version + 1 } })),
    deletePage: async () => ({ post: saved }), templatePreviewUrl: ({ id }) => `/preview/${id}`,
    putAutosave: async () => ({ applied: true }), getAutosave: async () => ({ autosave: null }), discardAutosave: async () => ({ ok: true }),
  };
  const hooks: PageEditorDependencies["hooks"] = {
    useCachedLoader: ({ fetch }) => useMemo(() => ({ load: (options?: { fetch: typeof fetch }) => (options?.fetch ?? fetch)() }), [fetch]),
    useInvalidate: () => () => {}, useFetchMutation: ({ run }) => ({ mutate: run }),
    useLocaleHook: () => "en", useDevicePreviewDevice: () => ({ device: "desktop", setDevice: () => {} }),
    usePreviewPaneWidth: () => ({ frameRef: () => {}, paneWidth: 900 }), useDirtyGuard, useSettlementGeneration,
    useAgentScreenEntry: () => {}, useExternalEntryRefresh,
    useContentRefreshSubscription: ({ onRefresh }) => { refresh = onRefresh; },
    useStandingDraftAutosave: () => ({ recoverableDraft: null, staleBasis: null, dismissRecoverable: () => {}, scheduleAutosave,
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
    prettifyHtml, unchangedSaveHandlers, pageDirtyGuardBaseline, pageRefreshMayHaveUnsavedEdits,
    pageEditableHtml, pageAcceptsHtmlBody, createEmbedPlaceholderDescriber, slugRedirectPath,
    derivePostSlugBase, isAutomaticPostSlug,
    editorTemplateOptions, pagePreviewFormTarget, buildPageAutosaveDraft, buildPageSavePlan,
    pagePartialSaveMessage, pageSaveSuccessMessage, pageUnchangedSaveMessage,
    writePage, applySavedPage, applySaveFailure, PageBodyWriteError, readVersionConflict,
    isUnexpectedServerFailure: () => false, setTimeout, clearTimeout, document, window,
  } satisfies Omit<PageEditorDependencies, "locale" | "hooks">;
  const binding = bindPageEditorHooks({ hooks, deps });
  return { ...binding, port, deps, hooks, scheduleAutosave, refresh: () => refresh(), external: (next: AdminPost) => { saved = next; } };
}

/** The host slots are inert except for the controls whose callbacks the editor owns. */
function editorViewFixture({ binding }: { binding: ReturnType<typeof editorBinding> }): Omit<PageEditorProps, "slug"> {
  return {
    hooks: {
      usePageEditorHook: binding.useWiredPageEditor, useTabBarKeyboardHook: useTabBarKeyboard,
      useThemePreviewFrameHook: required => ({ ...required, revision: 0 }),
      usePreviewEmbedIds: () => [], useWiredTermPicker: vi.fn(), useTermListReveal: vi.fn(),
    },
    kit: {
      Icon: () => null, InteractiveHtmlEditor: () => null,
      ConfirmDialog: ({ open, title, body, confirmLabel, pending, onConfirm, onCancel }) => open ? (
        <div role="dialog" aria-label={title}>{body}
          <button disabled={pending} onClick={onCancel}>Cancel</button>
          <button disabled={pending} onClick={onConfirm}>{confirmLabel}</button>
        </div>
      ) : null,
      DevicePreviewFrame: ({ children }) => <div>{children}</div>, DevicePreviewToggle: () => null,
      ViewTemplateButton: ({ disabled, onClick }) => <button disabled={disabled} onClick={onClick}>Inspect template</button>,
      WiredThemePreviewReloadButton: () => <button>Reload preview</button>,
      TermPicker: () => null, SuggestInput: () => null, TemplateSourceModal: () => null,
      PageExternalChangeBanner: ({ onLoadLatest, onKeepEdits }) => <div role="region" aria-label="Outside change">
        <button onClick={onLoadLatest}>Load outside change</button><button onClick={onKeepEdits}>Keep my edits</button>
      </div>,
    },
    deps: {
      siteUrl: ({ path }) => `https://site.test${path}`, pagePublicPath: ({ slug }) => `/${slug}`,
      pagePickerValue: ({ templateChoice }) => templateChoice ?? THEME_DEFAULT_SENTINEL,
      resolveTabBarTabIndex, standingDraftRecoveryMessage: () => "Recover the previous draft",
      pageExternalChangeBindings: { agentHandle, copy: { messageKey: "outside", regionAgentLabel: "outside", loadLatestAgentLabel: "load", keepEditsAgentLabel: "keep" } },
      pickerValueToChoice, THEME_DEFAULT_SENTINEL, pageAutosaveStaleBasisMessage, pageVersionConflictMessage,
      devicePreviewWidths: DEVICE_PREVIEW_WIDTHS, isProtectedEmbedElement, pagePreviewYoutubeIds,
      previewIframeSandbox: PAGE_PREVIEW_IFRAME_SANDBOX, pageEditorSurface,
      videoLink: ({ id }) => `https://www.youtube.com/watch?v=${id}`, isDevMode: false,
    },
  };
}

function pendingResult<T>(_required: Record<string, never>) {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test("controller keeps authored documents untouched and validates metadata before writing pending HTML", async () => {
  const doc = { ...editorPage, bodyFormat: "doc" as const, bodyJson: { type: "doc", content: [{ type: "paragraph" }] }, bodyHtml: null };
  const binding = editorBinding({ page: doc });
  const mounted = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(mounted.result.current.page?.id).toBe(doc.id));
  await act(async () => { await mounted.result.current.save(); });
  expect(binding.port.updatePost).toHaveBeenCalledWith({ target: { id: doc.id }, patch: expect.objectContaining({ bodyJson: doc.bodyJson, expectedVersion: 3 }) });
  expect(binding.port.updatePageHtml).not.toHaveBeenCalled();
  mounted.unmount();
  const html = editorBinding();
  const partial = vi.spyOn(html.deps, "pagePartialSaveMessage");
  const refused = new Error("conflict");
  vi.mocked(html.port.updatePost).mockRejectedValue(refused);
  const editor = renderHook(() => html.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(editor.result.current.page?.id).toBe(editorPage.id));
  act(() => editor.result.current.setHtml("<p>pending</p>"));
  await act(async () => { await editor.result.current.save(); });
  expect(html.port.updatePageHtml).not.toHaveBeenCalled();
  expect(editor.result.current.html).toBe("<p>pending</p>");
  vi.mocked(html.port.updatePost).mockResolvedValue({ post: { ...editorPage, version: 4 } });
  vi.mocked(html.port.updatePageHtml).mockRejectedValue(new Error("body failed"));
  await act(async () => { await editor.result.current.save(); });
  expect(editor.result.current.page?.version).toBe(4);
  expect(editor.result.current.html).toBe("<p>pending</p>");
  expect(editor.result.current.dirty).toBe(true);
  expect(editor.result.current.error).toContain("body failed");
  expect(partial).toHaveBeenCalledWith({ t: html.deps.t, locale: "en", reason: expect.objectContaining({ message: "body failed" }) });
});

test("pending canvas edits flush before save and external updates leave a dirty working copy intact", async () => {
  const binding = editorBinding();
  const editor = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(editor.result.current.page?.id).toBe(editorPage.id));
  const flush = vi.fn(async () => "<p>pending canvas edit</p>");
  editor.result.current.interactiveEditorRef.current = { flush };
  await act(async () => { await editor.result.current.save(); });
  expect(flush).toHaveBeenCalledTimes(1);
  expect(binding.port.updatePageHtml).toHaveBeenCalledWith({ id: editorPage.id, html: "<p>pending canvas edit</p>", expectedVersion: 4 });
  act(() => editor.result.current.setHtml("<p>unsaved local</p>"));
  binding.external({ ...editorPage, version: 9, bodyHtml: "<p>remote</p>" });
  await act(async () => { binding.refresh(); });
  await waitFor(() => expect(editor.result.current.pendingExternalVersion).toBe(9));
  expect(editor.result.current.html).toBe("<p>unsaved local</p>");
});

test("HTML pane edits preserve exact source in both the displayed draft and the working copy", async () => {
  const binding = editorBinding();
  const user = userEvent.setup();
  const current: { value: PageEditorController | null } = { value: null };
  let editorView: PageEditorController["view"] = "html";
  let canvasStyling: PageEditorController["canvasStyling"] = { status: "ready", styling: {} };
  const view: Omit<PageEditorProps, "slug"> = {
    hooks: {
      usePageEditorHook: required => {
        const editor = binding.useWiredPageEditor(required);
        current.value = editor;
        return { ...editor, view: editorView, canvasStyling, availableTemplates: ["page.html"] };
      },
      useTabBarKeyboardHook: () => ({ onKeyDown: () => {} }),
      useThemePreviewFrameHook: required => ({ ...required, revision: 0 }),
      usePreviewEmbedIds: () => [], useWiredTermPicker: vi.fn(), useTermListReveal: vi.fn(),
    },
    kit: {
      Icon: () => null, ConfirmDialog: () => null, InteractiveHtmlEditor: () => null,
      DevicePreviewFrame: ({ children }) => <div>{children}</div>, DevicePreviewToggle: ({ device, setDevice, handlePrefix }) => <button data-handle={handlePrefix} onClick={() => setDevice("mobile")}>Width: {device}</button>,
      ViewTemplateButton: ({ disabled, onClick }) => <button disabled={disabled} onClick={onClick}>Inspect template</button>, WiredThemePreviewReloadButton: () => null, TermPicker: () => null,
      SuggestInput: () => null, TemplateSourceModal: ({ themeId, templateFilename, onClose }) => <div role="dialog" aria-label="Template source"><p>{themeId}/{templateFilename}</p><button onClick={onClose}>Close source</button></div>, PageExternalChangeBanner: () => null,
    },
    deps: {
      siteUrl: ({ path }) => path, pagePublicPath: ({ slug }) => `/${slug}`,
      pagePickerValue: ({ templateChoice, availableTemplates }) => templateChoice ?? availableTemplates[0] ?? "host-default",
      resolveTabBarTabIndex: ({ activeId, tab }) => activeId === tab.id ? 0 : -1,
      standingDraftRecoveryMessage: () => "recover",
      pageExternalChangeBindings: { agentHandle, copy: { messageKey: "changed", regionAgentLabel: "changed", loadLatestAgentLabel: "load", keepEditsAgentLabel: "keep" } },
      pickerValueToChoice: vi.fn(({ value }: { value: string }) => value === "host-default" ? null : value),
      THEME_DEFAULT_SENTINEL: "host-default", pageAutosaveStaleBasisMessage, pageVersionConflictMessage,
      devicePreviewWidths: DEVICE_PREVIEW_WIDTHS, isProtectedEmbedElement: vi.fn(isProtectedEmbedElement), pagePreviewYoutubeIds,
      previewIframeSandbox: PAGE_PREVIEW_IFRAME_SANDBOX,
      pageEditorSurface, videoLink: ({ id }) => `https://www.youtube.com/watch?v=${id}`, isDevMode: false,
    },
  };
  const Editor = bindPageEditor(view);
  const mounted = render(<Editor slug="page" />);
  await screen.findByLabelText("Page HTML");
  expect(screen.queryByRole("button", { name: "Width: desktop" })).toBeNull();
  const textarea = screen.getByLabelText<HTMLTextAreaElement>("Page HTML");
  textarea.scrollTop = 143;
  fireEvent.scroll(textarea);
  const source = "<section> authored\n<strong>text</strong> </section>";
  fireEvent.change(screen.getByLabelText("Page HTML"), { target: { value: source } });
  expect(current.value?.draftHtml).toBe(source);
  expect(current.value?.html).toBe(source);
  expect(screen.getByLabelText<HTMLTextAreaElement>("Page HTML").value).toBe(source);
  expect(screen.getByRole<HTMLOptionElement>("option", { name: "Theme default" }).value).toBe("host-default");
  fireEvent.change(screen.getByLabelText("Template"), { target: { value: "page.html" } });
  expect(view.deps.pickerValueToChoice).toHaveBeenCalledWith({ value: "page.html" });
  await waitFor(() => expect(current.value?.templateChoice).toBe("page.html"));
  await user.click(screen.getByRole("button", { name: "Inspect template" }));
  expect(screen.getByRole("dialog", { name: "Template source" })).toHaveTextContent("theme/page.html");
  await user.click(screen.getByRole("button", { name: "Close source" }));
  expect(screen.queryByRole("dialog", { name: "Template source" })).toBeNull();
  // Owner (2026-11-26): choosing a template must never remove the way back to Theme default.
  expect(screen.getByRole<HTMLOptionElement>("option", { name: "Theme default" }).value).toBe("host-default");
  fireEvent.change(screen.getByLabelText("Template"), { target: { value: "host-default" } });
  expect(view.deps.pickerValueToChoice).toHaveBeenLastCalledWith({ value: "host-default" });
  await waitFor(() => expect(current.value?.templateChoice).toBeNull());
  const inspectDefault = screen.getByRole("button", { name: "Inspect template" });
  expect(inspectDefault).toBeEnabled();
  await user.click(inspectDefault);
  expect(screen.getByRole("dialog", { name: "Template source" })).toHaveTextContent("theme/page.html");
  await user.click(screen.getByRole("button", { name: "Close source" }));
  fireEvent.change(screen.getByLabelText("Template"), { target: { value: "" } });
  expect(view.deps.pickerValueToChoice).toHaveBeenLastCalledWith({ value: "" });
  await waitFor(() => expect(current.value?.templateChoice).toBe(""));
  expect(screen.queryByRole("button", { name: "Inspect template" })).not.toBeInTheDocument();
  expect(screen.getByRole<HTMLOptionElement>("option", { name: "Theme default" }).value).toBe("host-default");
  const frame = vi.fn(DevicePreviewFrame);
  view.kit.DevicePreviewFrame = frame;
  view.deps.devicePreviewWidths = { ...DEVICE_PREVIEW_WIDTHS, desktop: 1111 };
  view.deps.previewIframeSandbox = "allow-scripts";
  const videos = vi.fn(pagePreviewYoutubeIds);
  view.deps.pagePreviewYoutubeIds = videos;
  editorView = "preview";
  mounted.rerender(<Editor slug="page" />);
  expect(frame.mock.calls[0]![0].width).toBe(1111);
  expect(videos).toHaveBeenCalledWith({ html: source, bodyJson: undefined });
  expect(screen.getByTitle("Page preview").getAttribute("sandbox")).toBe("allow-scripts");
  expect(screen.getByRole("button", { name: "Width: desktop" })).toHaveAttribute("data-handle", "page-preview-width");
  const expand = screen.getByRole("button", { name: "Show full screen" });
  await user.click(expand);
  const exit = screen.getByRole("button", { name: "Exit full screen" });
  expect(exit.getAttribute("data-agent-label")).toMatch(/^Exit full screen: exit fullscreen to collapse/);
  await user.keyboard("{Escape}");
  expect(screen.getByRole("button", { name: "Show full screen" })).toBeVisible();
  editorView = "html";
  mounted.rerender(<Editor slug="page" />);
  expect(screen.getByLabelText<HTMLTextAreaElement>("Page HTML").scrollTop).toBe(143);
  const interactive = vi.fn((_props: ComponentProps<PageEditorProps["kit"]["InteractiveHtmlEditor"]>) => null);
  view.kit.InteractiveHtmlEditor = interactive;
  editorView = "interactive";
  canvasStyling = { status: "pending" };
  mounted.rerender(<Editor slug="page" />);
  expect(screen.getByText("Loading the theme's styles…")).toBeVisible();
  expect(interactive).not.toHaveBeenCalled();
  canvasStyling = { status: "ready", styling: {} };
  mounted.rerender(<Editor slug="page" />);
  expect(interactive.mock.calls[0]![0].isProtectedElement).toBe(view.deps.isProtectedEmbedElement);
});

test("page editor uses host load, formatting, dirty, preview, recovery and save rules", async () => {
  const binding = editorBinding();
  const calls = {
    describe: vi.spyOn(binding.deps, "createEmbedPlaceholderDescriber"),
    redirect: vi.spyOn(binding.deps, "slugRedirectPath"),
    templates: vi.spyOn(binding.deps, "editorTemplateOptions"),
    editable: vi.spyOn(binding.deps, "pageEditableHtml"),
    accepts: vi.spyOn(binding.deps, "pageAcceptsHtmlBody"),
    baseline: vi.spyOn(binding.deps, "pageDirtyGuardBaseline"),
    refresh: vi.spyOn(binding.deps, "pageRefreshMayHaveUnsavedEdits"),
    unchanged: vi.spyOn(binding.deps, "unchangedSaveHandlers"),
    target: vi.spyOn(binding.deps, "pagePreviewFormTarget"),
    draft: vi.spyOn(binding.deps, "buildPageAutosaveDraft"),
    plan: vi.spyOn(binding.deps, "buildPageSavePlan"),
    success: vi.spyOn(binding.deps, "pageSaveSuccessMessage"),
    format: vi.spyOn(binding.deps, "prettifyHtml").mockImplementation(({ html }) => `display:${html}`),
  };
  const editor = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(editor.result.current.page?.id).toBe(editorPage.id));
  expect(calls.describe).toHaveBeenCalledTimes(1);
  expect(calls.redirect).toHaveBeenCalledWith({ base: "/pages", requestedId: "page", item: editorPage });
  expect(calls.templates).toHaveBeenCalledWith({ templates: [], savedTemplate: undefined });
  expect(calls.editable).toHaveBeenCalledWith(editorPage);
  expect(calls.baseline).toHaveBeenCalledWith({ page: editorPage, savedHtml: editorPage.bodyHtml, savedTemplateChoice: null });
  expect(calls.unchanged).toHaveBeenCalled();
  expect(calls.target).toHaveBeenCalledWith({ page: editorPage });
  expect(editor.result.current.previewFormTarget).toBe("page-preview-pending-page-id");
  act(() => editor.result.current.setView("html"));
  await waitFor(() => expect(editor.result.current.view).toBe("html"));
  expect(editor.result.current.draftHtml).toBe(`display:${editorPage.bodyHtml}`);
  expect(editor.result.current.html).toBe(editorPage.bodyHtml);
  expect(editor.result.current.dirty).toBe(false);
  act(() => editor.result.current.setHtml("<p>pending</p>"));
  expect(calls.accepts).toHaveBeenCalledWith({ page: editorPage, html: "<p>pending</p>" });
  expect(calls.draft).toHaveBeenCalledWith({ page: editorPage, form: { title: "Page", slug: "page", html: "<p>pending</p>" } });
  expect(binding.scheduleAutosave).toHaveBeenCalledWith({ bodyFormat: "html", bodyHtml: "<p>pending</p>", title: "Page", slug: "page", baseVersion: 3 });
  await act(async () => { await editor.result.current.save(); });
  expect(calls.plan).toHaveBeenCalledWith({ page: editorPage, form: { title: "Page", slug: "page", status: "draft", templateChoice: null, html: "<p>pending</p>" } }, { nextStatus: undefined });
  expect(calls.success).toHaveBeenCalled();
  expect(editor.result.current.message).toBe("Saved");
  binding.external({ ...editorPage, version: 9, bodyHtml: "<p>remote</p>" });
  await act(async () => { binding.refresh(); });
  await waitFor(() => expect(editor.result.current.html).toBe("<p>remote</p>"));
  expect(editor.result.current.draftHtml).toBe("display:<p>remote</p>");
  expect(calls.editable).toHaveBeenCalledWith({ ...editorPage, version: 9, bodyHtml: "<p>remote</p>" });
  expect(calls.refresh).toHaveBeenCalled();
  expect(calls.describe).toHaveBeenCalledTimes(1);
});

test("restored drafts format only the display and unchanged saves use the host message", async () => {
  const binding = editorBinding();
  const autosave = {
    ...binding.hooks.useStandingDraftAutosave({ port: binding.port, entryId: editorPage.id, enabled: true }),
    recoverableDraft: { bodyFormat: "html" as const, bodyHtml: "<p>restored</p>", title: "Recovered", slug: "recovered", baseVersion: 3, savedAt: editorPage.updatedAt, savedByPrincipalId: "owner" },
  };
  binding.hooks.useStandingDraftAutosave = () => autosave;
  const format = vi.spyOn(binding.deps, "prettifyHtml").mockImplementation(({ html }) => `display:${html}`);
  const unchanged = vi.spyOn(binding.deps, "pageUnchangedSaveMessage");
  vi.mocked(binding.port.updatePost).mockResolvedValue({ post: editorPage });
  vi.mocked(binding.port.updatePageHtml).mockResolvedValue({ post: editorPage });
  const editor = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(editor.result.current.page?.id).toBe(editorPage.id));
  await act(async () => { await editor.result.current.save(); });
  expect(unchanged).toHaveBeenCalledWith({ t: binding.deps.t, locale: "en", version: 3 });
  expect(editor.result.current.message).toBe("No changes found · nothing new saved (version 3)");
  act(() => editor.result.current.restoreRecoveredDraft());
  expect(format).toHaveBeenCalledWith({ html: "<p>restored</p>" });
  expect(editor.result.current.html).toBe("<p>restored</p>");
  expect(editor.result.current.draftHtml).toBe("display:<p>restored</p>");
  expect(editor.result.current.contentRevision).toBe(1);
});

test("page change notices use the host message functions", () => {
  const stale = vi.fn(pageAutosaveStaleBasisMessage).mockReturnValue("HOST STALE V3");
  const conflict = vi.fn(pageVersionConflictMessage).mockReturnValue("HOST CONFLICT V4");
  const draft = { bodyFormat: "html" as const, bodyHtml: "<p>pending</p>", title: "Page", slug: "page", baseVersion: 3 };
  const t = (key: string) => key;
  const mounted = render(<PageAutosaveStaleBanner staleBasis={{ baseVersion: 3, draft }} t={t} deps={{ pageAutosaveStaleBasisMessage: stale }} />);
  expect(stale).toHaveBeenCalledWith({ t, baseVersion: 3, draft });
  expect(screen.getByText("HOST STALE V3").textContent).toBe("HOST STALE V3");
  mounted.rerender(<PageVersionConflictBanner saveConflict={{ expectedVersion: 3, currentVersion: 4, attemptedStatus: undefined }}
    onSaveAnyway={() => {}} onLoadLatest={() => {}} onDismiss={() => {}} t={t} deps={{ pageVersionConflictMessage: conflict }} />);
  expect(conflict).toHaveBeenCalledWith({ t, expectedVersion: 3, currentVersion: 4, attemptedStatus: undefined });
  expect(screen.getByText("HOST CONFLICT V4").textContent).toBe("HOST CONFLICT V4");
});

test("draft recovery and version-conflict notices act only on the control selected by the operator", async () => {
  const user = userEvent.setup();
  const t = (key: string) => key;
  const draft = {
    bodyFormat: "html" as const, bodyHtml: "<p>Recovered text</p>", title: "Recovered title", slug: "recovered",
    baseVersion: 3, savedAt: "2026-11-26T01:00:00Z", savedByPrincipalId: "operator-7",
  };
  const standingDraftRecoveryMessage = vi.fn<Parameters<typeof PageEditorNotices>[0]["deps"]["standingDraftRecoveryMessage"]>(() => "Check the previous draft before replacing this editor.");
  const kit: PageEditorProps["kit"] = {
    Icon: () => null, ConfirmDialog: () => null, InteractiveHtmlEditor: () => null, DevicePreviewFrame: () => null,
    DevicePreviewToggle: () => null, ViewTemplateButton: () => null, WiredThemePreviewReloadButton: () => null,
    TermPicker: () => null, SuggestInput: () => null, TemplateSourceModal: () => null,
    PageExternalChangeBanner: ({ onKeepEdits }: ComponentProps<PageEditorProps["kit"]["PageExternalChangeBanner"]>) =>
      <button onClick={() => onKeepEdits()}>Keep edits from external change</button>,
  };
  const deps: PageEditorProps["deps"] = {
    standingDraftRecoveryMessage, pageVersionConflictMessage, pageAutosaveStaleBasisMessage,
    pageExternalChangeBindings: { agentHandle, copy: { messageKey: "outside", regionAgentLabel: "outside", loadLatestAgentLabel: "load", keepEditsAgentLabel: "keep" } },
    siteUrl: ({ path }) => path, pagePublicPath: ({ slug }) => `/${slug}`, pagePickerValue: () => "",
    resolveTabBarTabIndex: () => 0, pageEditorSurface: () => ({ kind: "preview" }), pickerValueToChoice,
    THEME_DEFAULT_SENTINEL, devicePreviewWidths: DEVICE_PREVIEW_WIDTHS, isProtectedEmbedElement, pagePreviewYoutubeIds,
    previewIframeSandbox: PAGE_PREVIEW_IFRAME_SANDBOX, videoLink: ({ id }) => id, isDevMode: false,
  };
  const props = {
    t, kit, deps, recoverableDraft: draft, serverUpdatedAt: editorPage.updatedAt,
    onRestore: vi.fn(), onDiscard: vi.fn(), autosaveStaleBasis: { baseVersion: 3, draft },
    saveConflict: { expectedVersion: 3, currentVersion: 9, attemptedStatus: "published" as const },
    onSaveAnyway: vi.fn(), onDismissConflict: vi.fn(), pendingExternalVersion: 9,
    onLoadExternalChange: vi.fn(), onDismissExternalChange: vi.fn(),
  };
  const view = render(<PageEditorNotices {...props} />);
  expect(screen.getByText("Check the previous draft before replacing this editor.")).toBeVisible();
  expect(standingDraftRecoveryMessage.mock.calls).toEqual([[{ draft, t, serverUpdatedAt: editorPage.updatedAt }]]);
  expect(screen.queryByRole("button", { name: "Keep edits from external change" })).toBeNull();
  expect(props.onRestore.mock.calls).toEqual([]);
  await user.click(screen.getByRole("button", { name: "Restore" }));
  await user.click(screen.getByRole("button", { name: "Discard" }));
  await user.click(screen.getByRole("button", { name: "Replace their version" }));
  await user.click(screen.getByRole("button", { name: "Load latest" }));
  await user.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(props.onRestore).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "click" }));
  expect(props.onDiscard).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "click" }));
  expect(props.onSaveAnyway).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "click" }));
  expect(props.onLoadExternalChange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "click" }));
  expect(props.onDismissConflict.mock.calls).toEqual([[]]);
  expect(props.onDismissExternalChange.mock.calls).toEqual([[]]);

  view.rerender(<PageEditorNotices {...props} saveConflict={null} recoverableDraft={null} />);
  expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Replace their version" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Keep edits from external change" }));
  expect(props.onDismissExternalChange.mock.calls).toEqual([[], []]);
});

test("preserves the rejected publish intent and local draft when rereading for an explicit overwrite", async () => {
  const binding = editorBinding();
  const conflict = new Error("another operator saved first");
  binding.deps.readVersionConflict = ({ error, attemptedStatus }: Parameters<PageEditorDependencies["readVersionConflict"]>[0]) =>
    error === conflict ? { expectedVersion: 3, currentVersion: 8, attemptedStatus } : null;
  vi.mocked(binding.port.updatePageHtml).mockRejectedValueOnce(conflict);
  const editor = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(editor.result.current.page).toEqual(editorPage));
  act(() => { editor.result.current.setTitle("Local headline"); editor.result.current.setHtml("<p>local copy</p>"); });
  await act(() => editor.result.current.save("published"));
  expect(editor.result.current.saveConflict).toEqual({ expectedVersion: 3, currentVersion: 8, attemptedStatus: "published" });
  // Publishing sends the HTML first, so the stale version is refused before the page can go live.
  expect(binding.port.updatePageHtml).toHaveBeenCalledExactlyOnceWith({ id: "page-id", expectedVersion: 3, html: "<p>local copy</p>" });
  expect(binding.port.updatePost).not.toHaveBeenCalled();

  vi.mocked(binding.port.getPage).mockRejectedValueOnce(new Error("read refused"));
  await act(() => editor.result.current.saveOverwritingConflict());
  expect(editor.result.current.error).toBe("could not re-read the current version — your changes are still here, try again");
  expect(editor.result.current.html).toBe("<p>local copy</p>");
  expect(binding.port.updatePageHtml).toHaveBeenCalledTimes(1);

  binding.external({ ...editorPage, version: 8, title: "Remote headline", bodyHtml: "<p>remote copy</p>" });
  await act(() => editor.result.current.saveOverwritingConflict());
  expect(vi.mocked(binding.port.getPage).mock.lastCall).toEqual([{ routeSlug: "page-id" }]);
  expect(vi.mocked(binding.port.updatePost).mock.lastCall?.[0]).toMatchObject({
    target: { id: "page-id" }, patch: { title: "Local headline", expectedVersion: 9, status: "published" },
  });
  expect(binding.port.updatePageHtml).toHaveBeenLastCalledWith({ id: "page-id", expectedVersion: 8, html: "<p>local copy</p>" });
  expect(editor.result.current.status).toBe("published");
  expect(editor.result.current.saveConflict).toBeNull();
});

test("a failed overwrite keeps the loaded version, so the next ordinary Save is still refused", async () => {
  const binding = editorBinding();
  const conflict = new Error("another operator saved first");
  binding.deps.readVersionConflict = ({ error, attemptedStatus }: Parameters<PageEditorDependencies["readVersionConflict"]>[0]) =>
    error === conflict ? { expectedVersion: 3, currentVersion: 8, attemptedStatus } : null;
  const theirs = { ...editorPage, version: 8, title: "Remote headline", bodyHtml: "<p>remote copy</p>" };
  const save = vi.mocked(binding.port.updatePost).getMockImplementation()!;
  vi.mocked(binding.port.updatePost).mockImplementation(async (required) => {
    if (required.patch.expectedVersion !== 8) throw conflict;
    return save(required);
  });
  const editor = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(editor.result.current.page).toEqual(editorPage));
  act(() => editor.result.current.setTitle("Local headline"));
  binding.external(theirs);
  await act(() => editor.result.current.save());
  expect(editor.result.current.saveConflict).not.toBeNull();

  vi.mocked(binding.port.updatePost).mockRejectedValueOnce(new Error("network down"));
  await act(() => editor.result.current.saveOverwritingConflict());
  expect(editor.result.current.error).toContain("network down");
  expect(editor.result.current.page).toEqual(editorPage);

  await act(() => editor.result.current.save());
  expect(vi.mocked(binding.port.updatePost).mock.lastCall?.[0].patch.expectedVersion).toBe(3);
  expect(editor.result.current.saveConflict).toEqual({ expectedVersion: 3, currentVersion: 8, attemptedStatus: undefined });
  await act(() => editor.result.current.saveOverwritingConflict());
  expect(editor.result.current.page).toMatchObject({ title: "Local headline", version: 10 });
});

test("a publish whose status write fails keeps the stored HTML as saved and the page a draft", async () => {
  const binding = editorBinding();
  vi.mocked(binding.port.updatePost).mockRejectedValueOnce(new Error("slug taken"));
  const editor = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(editor.result.current.page).toEqual(editorPage));
  act(() => { editor.result.current.setTitle("New headline"); editor.result.current.setHtml("<p>new</p>"); });
  await act(() => editor.result.current.save("published"));
  expect(editor.result.current.page).toMatchObject({ status: "draft", version: 4, bodyHtml: "<p>new</p>" });
  expect(editor.result.current.status).toBe("draft");
  expect(editor.result.current.title).toBe("New headline");
  expect(editor.result.current.dirty).toBe(true);
  expect(editor.result.current.error).toBe("The page content was saved, but the title, slug and status weren't. Your changes are still here — try again. (slug taken)");
  await act(() => editor.result.current.save("published"));
  expect(editor.result.current.page).toMatchObject({ status: "published", title: "New headline" });
  expect(editor.result.current.error).toBeNull();
});

test("exposes a localized load error through the override binding, without hydrating stale route data", async () => {
  const binding = editorBinding();
  vi.mocked(binding.port.getPage).mockRejectedValueOnce(new Error("not available"));
  const translate = vi.fn(({ locale, key }: { locale: string; key: string }) => `${locale} / ${key}`);
  const navigate = vi.fn();
  const { result } = renderHook(() => binding.usePageEditor({
    routeSlug: "home", deps: { port: binding.port, themeCanvasPort: binding.deps.themeCanvasPort, locale: "de", navigate, t: translate },
  }));
  await waitFor(() => expect(result.current.error).toBe("de / failed to load page"));
  expect(result.current.page).toBeNull();
  expect(binding.port.getPage).toHaveBeenCalledWith({ routeSlug: "/" });
  expect(navigate.mock.calls).toEqual([]);
});

test("a failed page trash closes the confirmation and reports the refusal, but a retry returns to Pages", async () => {
  const binding = editorBinding();
  const deletePage = vi.fn<PageEditorDependencies["port"]["deletePage"]>(async () => ({ post: editorPage }))
    .mockRejectedValueOnce(new Error("Cannot trash the public home page")).mockRejectedValueOnce("offline");
  binding.port.deletePage = deletePage;
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(result.current.page).toEqual(editorPage));
  for (const error of ["Cannot trash the public home page", "failed to delete page"]) {
    act(() => result.current.setConfirmingDelete(true));
    await act(() => result.current.remove());
    expect(result.current).toMatchObject({ error, confirmingDelete: false, deleting: false, page: editorPage });
    expect(binding.deps.navigate.mock.calls).toEqual([]);
  }
  await act(() => result.current.remove());
  expect(deletePage.mock.calls).toEqual([[{ id: "page-id" }], [{ id: "page-id" }], [{ id: "page-id" }]]);
  expect(binding.deps.navigate.mock.calls).toEqual([["/pages"]]);
});

test("debounces draft preview submissions and cancels them on a view change", async () => {
  const binding = editorBinding();
  // Resolve the timer global per call, so the fake timers installed below drive the debounce.
  binding.deps.setTimeout = Object.assign((handler: () => void, ms?: number) => setTimeout(handler, ms), setTimeout);
  binding.deps.clearTimeout = (...args) => clearTimeout(...args);
  const editor = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(editor.result.current.page).toEqual(editorPage));
  vi.useFakeTimers();
  try {
    const form = document.createElement("form");
    const submit = vi.fn();
    form.submit = submit;
    act(() => editor.result.current.previewFormRef(form));
    act(() => { vi.advanceTimersByTime(499); });
    expect(submit.mock.calls).toEqual([]);
    act(() => editor.result.current.setHtml("<p>latest keystroke</p>"));
    act(() => { vi.advanceTimersByTime(499); });
    expect(submit.mock.calls).toEqual([]);
    act(() => { vi.advanceTimersByTime(1); });
    expect(submit.mock.calls).toEqual([[]]);
    act(() => editor.result.current.setHtml("<p>another edit</p>"));
    act(() => editor.result.current.setView("html"));
    act(() => { vi.advanceTimersByTime(1000); });
    expect(submit.mock.calls).toEqual([[]]);
  } finally {
    editor.unmount();
    vi.useRealTimers();
  }
});

test("restores the last readable preview scroll position after a frame reload", async () => {
  const binding = editorBinding();
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(result.current.page).toEqual(editorPage));
  const frame = document.createElement("iframe");
  result.current.onPreviewFrameLoad(frame); // Detached frames have no contentWindow.
  document.body.append(frame);
  try {
    const win = frame.contentWindow!;
    const scroll = vi.spyOn(win, "scrollTo").mockImplementation(() => {});
    result.current.onPreviewFrameLoad(frame);
    expect(scroll.mock.calls).toEqual([[0, 0]]);
    Object.defineProperty(win, "scrollY", { value: 214, configurable: true });
    win.dispatchEvent(new Event("scroll"));
    result.current.onPreviewFrameLoad(frame);
    expect(scroll.mock.calls).toEqual([[0, 0], [0, 214]]);
    scroll.mockImplementationOnce(() => { throw new DOMException("Not readable", "SecurityError"); });
    result.current.onPreviewFrameLoad(frame);
    expect(scroll.mock.calls).toEqual([[0, 0], [0, 214], [0, 214]]);
  } finally {
    frame.remove();
  }
});

test("does not navigate away on declined confirmation, redirects after flushing an accepted canvas edit", async () => {
  const binding = editorBinding();
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  try {
    const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
    await waitFor(() => expect(result.current.page).toEqual(editorPage));
    act(() => result.current.setTitle("Unsaved title"));
    const preventDefault = vi.fn();
    await act(() => result.current.onBackLinkClick({ preventDefault }));
    expect(preventDefault.mock.calls).toEqual([[]]);
    expect(binding.deps.navigate.mock.calls).toEqual([]);
    act(() => result.current.setTitle(editorPage.title));
    result.current.interactiveEditorRef.current = { flush: async () => "<p>unreported edit</p>" };
    await act(() => result.current.onBackLinkClick({ preventDefault }));
    expect(preventDefault.mock.calls).toEqual([[], []]);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(result.current.html).toBe("<p>unreported edit</p>");
    expect(binding.deps.navigate.mock.calls).toEqual([["/pages"]]);
  } finally {
    confirm.mockRestore();
  }
});

test("localizes Page leave confirmation for tracked edits and flushed canvas edits", async () => {
  const binding = editorBinding();
  const message = "Tienes cambios sin guardar. ¿Salir sin guardar?";
  binding.hooks.useLocaleHook = () => "es";
  const t = createPageEditorTranslator({ commonDictionary: {
    es: { "You have unsaved changes. Leave without saving?": message },
  } });
  const { useWiredPageEditor } = bindPageEditorHooks({ hooks: binding.hooks, deps: { ...binding.deps, t } });
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  try {
    const { result } = renderHook(() => useWiredPageEditor({ routeSlug: "page" }));
    await waitFor(() => expect(result.current.page).toEqual(editorPage));
    expect(result.current.confirmLeave()).toBe(true);
    expect(confirm.mock.calls).toEqual([]);
    act(() => result.current.setTitle("Unsaved title"));
    const preventDefault = vi.fn();
    await act(() => result.current.onBackLinkClick({ preventDefault }));
    expect(preventDefault.mock.calls).toEqual([[]]);
    expect(binding.deps.navigate.mock.calls).toEqual([]);
    expect(confirm.mock.calls).toEqual([[message]]);
    act(() => result.current.setTitle(editorPage.title));
    result.current.interactiveEditorRef.current = { flush: async () => "<p>canvas edit</p>" };
    await act(() => result.current.onBackLinkClick({ preventDefault }));
    expect(preventDefault.mock.calls).toEqual([[], []]);
    expect(confirm.mock.calls).toEqual([[message], [message]]);
    expect(binding.deps.navigate.mock.calls).toEqual([["/pages"]]);
  } finally {
    confirm.mockRestore();
  }
});

test("rejects unsafe canvas transitions without losing the last intact HTML", async () => {
  const binding = editorBinding();
  const failure = new Error("canvas could not serialize");
  binding.hooks.useWiredInteractiveEditorFlush = ({ setHtml }) => useInteractiveEditorFlush({
    setHtml, isEditorSourceError: ({ error }) => error === failure,
    normalizeEmbedMarkerQuoting: ({ html }) => html, logger: { warn: () => {} },
  });
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(result.current.page).toEqual(editorPage));
  act(() => result.current.setView("interactive"));
  result.current.interactiveEditorRef.current = { flush: async () => { throw failure; } };

  await act(async () => {
    result.current.setView("preview");
    result.current.setTemplateChoice("new-template.html");
    result.current.onSave();
  });
  expect(result.current).toMatchObject({
    view: "interactive", html: "<p>saved</p>", templateChoice: null, confirmingUnchangedSave: false,
    error: "Can't edit this source visually. Use HTML.",
  });
  expect(binding.port.updatePost).not.toHaveBeenCalled();

  await act(async () => { result.current.setView("html"); });
  expect(result.current.view).toBe("html");
  expect(result.current.html).toBe("<p>saved</p>");
  result.current.interactiveEditorRef.current = { flush: async () => undefined };
  await act(async () => { result.current.onSave(); });
  expect(result.current.confirmingUnchangedSave).toBe(true);
  expect(binding.port.updatePost).not.toHaveBeenCalled();
});

test("leaves an unconfirmed discarded recovery draft available for retry", async () => {
  const binding = editorBinding();
  const baseline = binding.hooks.useStandingDraftAutosave({ port: binding.port, entryId: null, enabled: false });
  const draft = {
    bodyFormat: "html" as const, bodyHtml: "<p>Prior edits</p>", title: "Prior draft", slug: "prior-draft",
    baseVersion: 3, savedAt: editorPage.updatedAt, savedByPrincipalId: "previous-editor",
  };
  const clearStandingDraft = vi.fn<typeof baseline.clearStandingDraft>(async () => ({ discarded: false }));
  binding.hooks.useStandingDraftAutosave = () => ({ ...baseline, recoverableDraft: draft, clearStandingDraft });
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(result.current.page).toEqual(editorPage));
  await act(() => result.current.discardRecoveredDraft());
  expect(clearStandingDraft.mock.calls).toEqual([[{}, { keepOnFailure: true }]]);
  expect(result.current.recoverableDraft).toEqual(draft);
  expect(result.current.error).toBe("Could not discard the recovered draft. It is still saved and the banner is still here, so you can try Discard again or Restore it.");
  expect(result.current.html).toBe("<p>saved</p>");
});

test("a first Save after an unreported canvas edit persists it even when the next flush has nothing new", async () => {
  const binding = editorBinding();
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(result.current.page).toEqual(editorPage));
  act(() => result.current.setView("interactive"));
  expect(result.current.dirty).toBe(false);
  const flush = vi.fn<() => Promise<string | undefined>>(async () => undefined)
    .mockResolvedValueOnce("<p>Last editor keystroke</p>");
  result.current.interactiveEditorRef.current = { flush };

  await act(async () => { result.current.onSave(); });
  await waitFor(() => expect(result.current.saving).toBe(false));
  expect(result.current.confirmingUnchangedSave).toBe(false);
  expect(binding.port.updatePageHtml).toHaveBeenCalledExactlyOnceWith({
    id: "page-id", html: "<p>Last editor keystroke</p>", expectedVersion: 4,
  });
  expect(result.current.dirty).toBe(false);
});

test("header edits normalize pasted title lines, block Enter and keep the live link on the saved slug", async () => {
  const user = userEvent.setup();
  const view = editorViewFixture({ binding: editorBinding() });
  const onBackLinkClick = vi.fn(async (event: { preventDefault: () => void }) => event.preventDefault());
  function HeaderHarness(_required: Record<string, never>) {
    const [title, setTitle] = useState("Saved title");
    const [slug, setSlug] = useState("saved-slug");
    return <PageEditorHeader kit={view.kit} deps={view.deps} title={title} setTitle={setTitle}
      slug={slug} setSlug={setSlug} livePath="/saved-slug" onBackLinkClick={onBackLinkClick} t={key => key} />;
  }
  render(<HeaderHarness />);
  const title = screen.getByRole("textbox", { name: "Page title" });
  await user.clear(title);
  await user.paste("First\r\nSecond\nThird");
  expect(title).toHaveValue("First Second Third");
  await user.keyboard("{Enter}!");
  expect(title).toHaveValue("First Second Third!");
  const slug = screen.getByRole("textbox", { name: "URL slug" });
  await user.clear(slug);
  await user.type(slug, "unsaved-slug");
  expect(slug).toHaveValue("unsaved-slug");
  expect(screen.getByRole("link", { name: "view ↗" })).toHaveAttribute("href", "https://site.test/saved-slug");
  await user.click(screen.getByRole("link", { name: "Back: Pages" }));
  expect(onBackLinkClick).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ defaultPrevented: true, type: "click" }));
});

test("editor tabs accept clicks and arrow keys, Publish writes the draft and trash cancellation keeps the page", async () => {
  const user = userEvent.setup();
  const binding = editorBinding();
  const Editor = bindPageEditor(editorViewFixture({ binding }));
  render(<Editor slug="page" />);
  await screen.findByRole("textbox", { name: "Page title" });
  await user.click(screen.getByRole("tab", { name: "HTML" }));
  expect(screen.getByRole("textbox", { name: "Page HTML" })).toBeVisible();
  await user.keyboard("{ArrowRight}");
  expect(screen.getByRole("tab", { name: "Interactive" })).toHaveAttribute("aria-selected", "true");
  await user.click(screen.getByRole("button", { name: "Publish" }));
  await waitFor(() => expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("published"));
  expect(vi.mocked(binding.port.updatePost).mock.calls).toEqual([[{
    target: { id: "page-id" }, patch: { title: "Page", slug: "page", status: "published", templateChoice: null, expectedVersion: 3 },
  }]]);
  expect(binding.port.updatePageHtml).toHaveBeenCalledExactlyOnceWith({ id: "page-id", html: "<p>saved</p>", expectedVersion: 4 });
  expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
  await user.selectOptions(screen.getByRole("combobox", { name: "Status" }), "draft");
  expect(screen.getByRole("button", { name: "Publish" })).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Delete" }));
  expect(screen.getByRole("dialog", { name: "Move to trash?" })).toHaveTextContent('Move "Page" to trash?');
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog", { name: "Move to trash?" })).toBeNull();
  expect((await binding.port.getPage({ routeSlug: "page" })).post.status).toBe("published");
});

test("editor shows its load failure without page controls", async () => {
  const binding = editorBinding();
  vi.mocked(binding.port.getPage).mockRejectedValueOnce(new Error("load refused"));
  const Editor = bindPageEditor(editorViewFixture({ binding }));
  render(<Editor slug="page" />);
  expect(screen.getByText("Loading editor…")).toBeVisible();
  expect(await screen.findByText("failed to load page")).toBeVisible();
  expect(screen.queryByRole("tablist", { name: "Editor view" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
});

test("editor says a missing page does not exist and keeps the server's text and code", async () => {
  const binding = editorBinding();
  vi.mocked(binding.port.getPage).mockRejectedValueOnce(new AdminApiError({ message: "page 'gone' was not found", status: 404 }, { code: "ENTRY_NOT_FOUND" }));
  const Editor = bindPageEditor(editorViewFixture({ binding }));
  render(<Editor slug="gone" />);
  expect(await screen.findByText("This page does not exist. page 'gone' was not found (ENTRY_NOT_FOUND)")).toBeVisible();
});

test("published action feedback retains errors and success messages beside a dirty Save", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn();
  render(<PageEditorActions dirty message="Saved revision 7" error="Preview refresh failed" status="published"
    setStatus={vi.fn()} saving={false} onPublish={vi.fn()} onSave={onSave} onDeleteClick={vi.fn()} t={key => key} />);
  expect(screen.getByText("Saved revision 7")).toHaveClass("save-ok");
  expect(screen.getByText("Preview refresh failed")).toHaveClass("save-error");
  expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Save •" }));
  expect(onSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "click" }));
});

test("pending saves disable both Save and Publish", async () => {
  const user = userEvent.setup();
  const onPublish = vi.fn(), onSave = vi.fn();
  render(<PageEditorActions dirty={false} message={null} error={null} status="draft" setStatus={vi.fn()}
    saving onPublish={onPublish} onSave={onSave} onDeleteClick={vi.fn()} t={key => key} />);
  const publish = screen.getByRole("button", { name: "Publish" });
  const save = screen.getByRole("button", { name: "Saving…" });
  expect(publish).toBeDisabled();
  expect(save).toBeDisabled();
  await user.click(publish);
  await user.click(save);
  expect(onPublish.mock.calls).toEqual([]);
  expect(onSave.mock.calls).toEqual([]);
});

test.each(["doc", undefined] as const)("omits the HTML-only template picker for bodyFormat=%s", bodyFormat => {
  const view = editorViewFixture({ binding: editorBinding() });
  render(<PageEditorToolbarEnd kit={view.kit} deps={view.deps} view="preview" bodyFormat={bodyFormat}
    availableTemplates={["page.html"]} templateChoice="page.html" setTemplateChoice={vi.fn()} onViewTemplateClick={vi.fn()} t={key => key} />);
  expect(screen.queryByRole("combobox", { name: "Template" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Inspect template" })).toBeNull();
  expect(screen.getByRole("button", { name: "Reload preview" })).toBeVisible();
});

test("an HTML page with no theme templates hides inspection and disables selection", () => {
  const view = editorViewFixture({ binding: editorBinding() });
  render(<PageEditorToolbarEnd kit={view.kit} deps={view.deps} view="preview" bodyFormat="html"
    availableTemplates={[]} templateChoice={null} setTemplateChoice={vi.fn()} onViewTemplateClick={vi.fn()} t={key => key} />);
  expect(screen.getByRole("combobox", { name: "Template" })).toBeDisabled();
  expect(screen.getByRole("option", { name: "No templates for this theme" })).toHaveValue("");
  expect(screen.queryByRole("button", { name: "Inspect template" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Reload preview" })).toBeVisible();
});

test("conflict notices suppress the autosave warning and Replace retries the rejected publish with the fresh basis", async () => {
  const user = userEvent.setup();
  const binding = editorBinding();
  const autosave = binding.hooks.useStandingDraftAutosave({ port: binding.port, entryId: editorPage.id, enabled: true });
  binding.hooks.useStandingDraftAutosave = () => ({ ...autosave, staleBasis: {
    baseVersion: 3, draft: { bodyFormat: "html", bodyHtml: "<p>saved</p>", title: "Page", slug: "page", baseVersion: 3 },
  } });
  const conflict = new Error("version moved");
  binding.deps.readVersionConflict = ({ error, attemptedStatus }) => error === conflict
    ? { expectedVersion: 3, currentVersion: 8, attemptedStatus } : null;
  vi.mocked(binding.port.updatePost).mockRejectedValueOnce(conflict);
  const view = editorViewFixture({ binding });
  view.deps.pageAutosaveStaleBasisMessage = () => "Autosave paused on revision 3";
  const Editor = bindPageEditor(view);
  render(<Editor slug="page" />);
  await screen.findByRole("textbox", { name: "Page title" });
  expect(screen.getByText("Autosave paused on revision 3")).toBeVisible();
  await user.type(screen.getByRole("textbox", { name: "Page title" }), "!");
  await user.click(screen.getByRole("button", { name: "Publish" }));
  await screen.findByRole("button", { name: "Replace their version" });
  expect(screen.queryByText("Autosave paused on revision 3")).toBeNull();
  binding.external({ ...editorPage, version: 8, title: "Outside title" });
  await user.click(screen.getByRole("button", { name: "Replace their version" }));
  await waitFor(() => expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("published"));
  expect(vi.mocked(binding.port.updatePost).mock.lastCall).toEqual([{
    target: { id: "page-id" }, patch: { title: "Page!", slug: "page", status: "published", templateChoice: null, expectedVersion: 8 },
  }]);
  expect(screen.getByRole("textbox", { name: "Page title" })).toHaveValue("Page!");
  expect(screen.queryByRole("button", { name: "Replace their version" })).toBeNull();
});

test("the external-change Load control replaces a dirty working copy only after it is selected", async () => {
  const user = userEvent.setup();
  const binding = editorBinding();
  const Editor = bindPageEditor(editorViewFixture({ binding }));
  render(<Editor slug="page" />);
  const title = await screen.findByRole("textbox", { name: "Page title" });
  await user.type(title, " local");
  binding.external({ ...editorPage, version: 9, title: "Outside title", bodyHtml: "<p>outside body</p>" });
  await act(async () => binding.refresh());
  await screen.findByRole("region", { name: "Outside change" });
  expect(title).toHaveValue("Page local");
  await user.click(screen.getByRole("button", { name: "Load outside change" }));
  await waitFor(() => expect(title).toHaveValue("Outside title"));
  expect(screen.queryByRole("region", { name: "Outside change" })).toBeNull();
  await user.click(screen.getByRole("tab", { name: "HTML" }));
  expect(screen.getByRole("textbox", { name: "Page HTML" })).toHaveValue("<p>outside body</p>");
  expect(binding.port.updatePost).not.toHaveBeenCalled();
});

test("document pages pass their original structured body to the preview embed reader", async () => {
  const page = { ...editorPage, bodyFormat: "doc" as const, bodyHtml: null,
    bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Original document" }] }] } };
  const view = editorViewFixture({ binding: editorBinding({ page }) });
  const readEmbeds = vi.fn<PageEditorProps["deps"]["pagePreviewYoutubeIds"]>(() => ["doc-video"]);
  view.deps.pagePreviewYoutubeIds = readEmbeds;
  const Editor = bindPageEditor(view);
  render(<Editor slug="page" />);
  const link = await screen.findByRole("link", { name: "Watch on YouTube" });
  expect(readEmbeds).toHaveBeenCalledWith({ html: "", bodyJson: page.bodyJson });
  expect(link).toHaveAttribute("href", "https://www.youtube.com/watch?v=doc-video");
});

test("an untitled page follows its title until the address field is edited", async () => {
  const binding = editorBinding({ page: { ...editorPage, title: "Untitled", slug: "untitled" } });
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "untitled" }));
  await waitFor(() => expect(result.current.page?.slug).toBe("untitled"));
  act(() => result.current.setTitle("A new page"));
  expect(result.current.slug).toBe("a-new-page");
  act(() => result.current.setSlug("custom"));
  act(() => result.current.setTitle("Another title"));
  expect(result.current.slug).toBe("custom");
});

test("without the host's address rule the address stays as stored", async () => {
  const binding = editorBinding({ page: { ...editorPage, title: "Untitled", slug: "untitled" } });
  Reflect.deleteProperty(binding.deps, "derivePostSlugBase");
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "untitled" }));
  await waitFor(() => expect(result.current.page?.slug).toBe("untitled"));
  act(() => result.current.setTitle("A new page"));
  expect(result.current.slug).toBe("untitled");
});

test("without the host's address rule a save still asks for the title's address", async () => {
  const binding = editorBinding({ page: { ...editorPage, title: "Untitled", slug: "untitled" } });
  Reflect.deleteProperty(binding.deps, "derivePostSlugBase");
  Reflect.deleteProperty(binding.deps, "isAutomaticPostSlug");
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "untitled" }));
  await waitFor(() => expect(result.current.page?.slug).toBe("untitled"));
  act(() => result.current.setTitle("A new page"));
  await act(async () => { await result.current.save(); });
  expect(binding.port.updatePost).toHaveBeenCalledWith({ target: { id: editorPage.id }, patch: expect.objectContaining({ slug: "untitled", pageSlugFromTitle: true }) });
});

test("a page that disappears on refresh keeps its draft and rejects further saves", async () => {
  const binding = editorBinding();
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(result.current.page?.id).toBe(editorPage.id));
  act(() => result.current.setHtml("<p>Unsaved</p>"));
  vi.mocked(binding.port.getPage).mockRejectedValue(Object.assign(new Error("Not found"), { status: 404 }));
  await act(async () => { binding.refresh(); });
  await waitFor(() => expect(result.current.inTrash).toBe(true));
  await act(async () => { await result.current.save(); });
  expect(result.current.html).toBe("<p>Unsaved</p>");
  expect(binding.port.updatePost).not.toHaveBeenCalled();
  expect(binding.port.updatePageHtml).not.toHaveBeenCalled();
});

test("a page moved to Trash with nothing unsaved returns to the list", async () => {
  const binding = editorBinding();
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(result.current.page?.id).toBe(editorPage.id));
  vi.mocked(binding.port.getPage).mockRejectedValue(Object.assign(new Error("Not found"), { status: 404 }));
  await act(async () => { binding.refresh(); });
  await waitFor(() => expect(binding.deps.navigate).toHaveBeenCalledWith("/pages", { replace: true }));
});

test("a fresh read of a restored page clears the save block", async () => {
  const binding = editorBinding();
  const { result, rerender } = renderHook(
    ({ routeSlug }) => binding.useWiredPageEditor({ routeSlug }), { initialProps: { routeSlug: "page" } },
  );
  await waitFor(() => expect(result.current.page?.id).toBe(editorPage.id));
  vi.mocked(binding.port.getPage).mockRejectedValue(Object.assign(new Error("Not found"), { status: 404 }));
  await act(async () => { binding.refresh(); });
  await waitFor(() => expect(result.current.inTrash).toBe(true));

  vi.mocked(binding.port.getPage).mockImplementation(async ({ routeSlug }) => ({
    post: routeSlug === "other" ? { ...editorPage, id: "other-id", slug: "other" } : editorPage,
  }));
  rerender({ routeSlug: "other" });
  await waitFor(() => expect(result.current.page?.id).toBe("other-id"));
  rerender({ routeSlug: "page" });
  await waitFor(() => expect(result.current.page?.id).toBe(editorPage.id));
  expect(result.current.inTrash).toBe(false);
  act(() => result.current.setTitle("Restored and edited"));
  await act(async () => { await result.current.save(); });
  expect(binding.port.updatePost).toHaveBeenCalledWith(expect.objectContaining({
    patch: expect.objectContaining({ title: "Restored and edited" }),
  }));
});

test("saving a source edit keeps the surrounding markup verbatim", async () => {
  const binding = editorBinding();
  const source = '<div></div><div style="display:inline-block">Old</div><div style="white-space:pre-wrap"> x </div><pre>  y\r\n </pre><div>z</div>';
  binding.external({ ...editorPage, bodyHtml: source });
  const Editor = bindPageEditor(editorViewFixture({ binding }));
  render(<Editor slug="page" />);
  fireEvent.click(await screen.findByRole("tab", { name: "HTML" }));
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Page HTML" });
  expect(input.value).toBe(source.replace("\r\n", "\n"));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  fireEvent.click(await screen.findByRole("button", { name: "Save anyway" }));
  await waitFor(() => expect(binding.port.updatePageHtml).toHaveBeenCalledWith(expect.objectContaining({ html: source })));
  await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeEnabled());
  const edited = source.replace("Old", "New");
  fireEvent.change(input, { target: { value: input.value.replace("Old", "New") } });
  fireEvent.click(screen.getByRole("button", { name: "Save •" }));
  await waitFor(() => expect(binding.port.updatePageHtml).toHaveBeenCalledWith(
    expect.objectContaining({ html: edited }),
  ));
});

test("dev pane diagnostics report surface changes once and do not repeat for source keystrokes", async () => {
  const user = userEvent.setup();
  const binding = editorBinding();
  binding.hooks.useThemeCanvasStyling = () => ({ status: "pending" });
  const view = editorViewFixture({ binding });
  view.deps.isDevMode = true;
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  const now = vi.spyOn(performance, "now").mockReturnValue(12.6);
  try {
    const Editor = bindPageEditor(view);
    render(<Editor slug="page" />);
    await screen.findByRole("tab", { name: "HTML" });
    expect(info.mock.calls).toEqual([["[page-editor] interactive", { phase: "surface:preview", ms: 13 }]]);
    await user.click(screen.getByRole("tab", { name: "HTML" }));
    expect(info.mock.lastCall).toEqual(["[page-editor] interactive", { phase: "surface:html", ms: 13 }]);
    await user.type(screen.getByRole("textbox", { name: "Page HTML" }), "x");
    expect(screen.getByRole("textbox", { name: "Page HTML" })).toHaveValue("<p>saved</p>x");
    expect(info).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole("tab", { name: "Interactive" }));
    expect(screen.getByText("Loading the theme's styles…")).toBeVisible();
    expect(info.mock.calls).toEqual([
      ["[page-editor] interactive", { phase: "surface:preview", ms: 13 }],
      ["[page-editor] interactive", { phase: "surface:html", ms: 13 }],
      ["[page-editor] interactive", { phase: "surface:interactive-pending", ms: 13 }],
    ]);
  } finally {
    info.mockRestore();
    now.mockRestore();
  }
});

test("Save, overwrite and Delete stay inert until the initial page has loaded", async () => {
  const binding = editorBinding();
  const read = pendingResult<{ post: AdminPost }>({});
  vi.mocked(binding.port.getPage).mockReturnValueOnce(read.promise);
  const deletePage = vi.fn(binding.port.deletePage);
  binding.port.deletePage = deletePage;
  const mounted = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  expect(mounted.result.current.page).toBeNull();
  await act(async () => {
    await mounted.result.current.save();
    await mounted.result.current.saveOverwritingConflict();
    await mounted.result.current.remove();
  });
  expect(binding.port.getPage).toHaveBeenCalledExactlyOnceWith({ routeSlug: "page" });
  expect(binding.port.updatePost).not.toHaveBeenCalled();
  expect(binding.port.updatePageHtml).not.toHaveBeenCalled();
  expect(deletePage.mock.calls).toEqual([]);
  expect(binding.deps.navigate.mock.calls).toEqual([]);
  expect(mounted.result.current).toMatchObject({ saving: false, deleting: false, error: null });
  mounted.unmount();
  await act(async () => { read.resolve({ post: editorPage }); await read.promise; });
});

test.each(["save", "saveOverwritingConflict"] as const)("%s refuses a source-integrity flush failure before writing", async action => {
  const binding = editorBinding();
  const failure = new Error("Cannot serialize source");
  binding.hooks.useWiredInteractiveEditorFlush = ({ setHtml }) => useInteractiveEditorFlush({
    setHtml, isEditorSourceError: ({ error }) => error === failure,
    normalizeEmbedMarkerQuoting: ({ html }) => html, logger: { warn: () => {} },
  });
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(result.current.page).toEqual(editorPage));
  binding.external({ ...editorPage, version: 8 });
  result.current.interactiveEditorRef.current = { flush: async () => { throw failure; } };
  await act(async () => { await result.current[action](); });
  expect(result.current).toMatchObject({ html: "<p>saved</p>", saving: false, error: "Can't edit this source visually. Use HTML." });
  expect(binding.port.updatePost).not.toHaveBeenCalled();
  expect(binding.port.updatePageHtml).not.toHaveBeenCalled();
  expect(binding.deps.navigate.mock.calls).toEqual([]);
});

test("a successful slug rename replaces the editor URL with the saved slug", async () => {
  const binding = editorBinding();
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(result.current.page).toEqual(editorPage));
  act(() => result.current.setSlug("renamed-page"));
  await act(async () => { await result.current.save(); });
  expect(binding.deps.navigate.mock.calls).toEqual([["/pages/renamed-page", { replace: true }]]);
  expect((await binding.port.getPage({ routeSlug: "renamed-page" })).post).toMatchObject({ id: "page-id", slug: "renamed-page", version: 5 });
  expect(result.current).toMatchObject({ slug: "renamed-page", dirty: false, saving: false });
});

test.each([
  { outcome: "success", newerFirst: false }, { outcome: "failure", newerFirst: false },
  { outcome: "success", newerFirst: true }, { outcome: "failure", newerFirst: true },
])("a stale $outcome cannot repaint or unlock a newer save (newerFirst=$newerFirst)", async ({ outcome, newerFirst }) => {
  const page = { ...editorPage, bodyFormat: "doc" as const, bodyHtml: null, bodyJson: { type: "doc", content: [{ type: "paragraph" }] } };
  const binding = editorBinding({ page });
  const older = pendingResult<{ post: AdminPost }>({}), newer = pendingResult<{ post: AdminPost }>({});
  vi.mocked(binding.port.updatePost).mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
  const autosave = binding.hooks.useStandingDraftAutosave({ port: binding.port, entryId: page.id, enabled: true });
  const clearStandingDraft = vi.fn(async () => ({ discarded: true }));
  const preserveFailedSave = vi.fn();
  binding.hooks.useStandingDraftAutosave = () => ({ ...autosave, clearStandingDraft, preserveFailedSave });
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(result.current.page).toEqual(page));
  act(() => result.current.setTitle("First title"));
  let first!: Promise<void>, second!: Promise<void>;
  act(() => { first = result.current.save(); });
  await waitFor(() => expect(binding.port.updatePost).toHaveBeenCalledTimes(1));
  act(() => result.current.setTitle("Latest title"));
  act(() => { second = result.current.save("published"); });
  await waitFor(() => expect(binding.port.updatePost).toHaveBeenCalledTimes(2));
  const latest = { ...page, title: "Latest title", version: 5, status: "published" as const };
  if (newerFirst) await act(async () => { newer.resolve({ post: latest }); await second; });
  await act(async () => {
    if (outcome === "success") older.resolve({ post: { ...page, title: "First title", version: 4 } });
    else older.reject(new Error("Old request failed"));
    await first;
  });
  expect(result.current.page).toEqual(newerFirst ? latest : page);
  expect(result.current.saving).toBe(!newerFirst);
  expect(result.current.error).toBeNull();
  expect(preserveFailedSave.mock.calls).toEqual([]);
  expect(clearStandingDraft).toHaveBeenCalledTimes(newerFirst ? 1 : 0);
  if (!newerFirst) await act(async () => { newer.resolve({ post: latest }); await second; });
  expect(result.current).toMatchObject({ page: latest, title: "Latest title", status: "published", saving: false, error: null,
    message: "Saved title, slug, and status. This page's body uses the document editor and can't be edited here yet." });
  expect(clearStandingDraft.mock.calls).toEqual([[]]);
  expect(binding.port.updatePageHtml).not.toHaveBeenCalled();
  expect(vi.mocked(binding.port.updatePost).mock.calls.map(([args]) => args)).toEqual([
    { target: { id: "page-id" }, patch: { title: "First title", slug: "page", status: "draft", templateChoice: null, expectedVersion: 3, bodyJson: page.bodyJson } },
    { target: { id: "page-id" }, patch: { title: "Latest title", slug: "page", status: "published", templateChoice: null, expectedVersion: 3, bodyJson: page.bodyJson } },
  ]);
});

test.each([
  { slug: "/", routeSlug: "page-id", expected: [["/pages/home", { replace: true }]] },
  { slug: "/", routeSlug: "home", expected: [] },
  { slug: "home", routeSlug: "page-id", expected: [] },
])("hydrates $slug at $routeSlug without confusing the root alias with a real home page", async ({ slug, routeSlug, expected }) => {
  const page = { ...editorPage, slug };
  const binding = editorBinding({ page });
  binding.deps.pageAdminPath = ({ slug }) => slug === "/" ? "/pages/home" : "/pages/ordinary";
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug }));
  await waitFor(() => expect(result.current.page).toEqual(page));
  expect(result.current.slug).toBe(slug);
  expect(binding.deps.navigate.mock.calls).toEqual(expected);
  expect(binding.port.getPage).toHaveBeenCalledWith({ routeSlug: routeSlug === "home" ? "/" : routeSlug });
});

test("keeps a typed draft when locale and loader bindings change after hydration", async () => {
  const binding = editorBinding();
  const replacementPort = { ...binding.port, getPage: vi.fn<PageEditorDependencies["port"]["getPage"]>(async () => ({ post: { ...editorPage, title: "Server headline" } })) };
  const { result, rerender } = renderHook(({ locale, port }) => binding.usePageEditor({
    routeSlug: "page", deps: { ...binding.deps, locale, port },
  }), { initialProps: { locale: "en", port: binding.port } });
  await waitFor(() => expect(result.current.page).toEqual(editorPage));
  act(() => result.current.setTitle("Unpublished local headline"));
  rerender({ locale: "es", port: replacementPort });
  expect(result.current.title).toBe("Unpublished local headline");
  expect(result.current.dirty).toBe(true);
  expect(binding.port.getPage).toHaveBeenCalledTimes(1);
  expect(replacementPort.getPage.mock.calls).toEqual([]);
});

test.each(["resolve", "reject"] as const)("ignores a superseded route load that later %s", async outcome => {
  const binding = editorBinding();
  let resolve!: (value: { post: AdminPost }) => void;
  let reject!: (reason: Error) => void;
  const oldRead = new Promise<{ post: AdminPost }>((done, fail) => { resolve = done; reject = fail; });
  const current = { ...editorPage, id: "new-id", slug: "new", title: "Current page" };
  vi.mocked(binding.port.getPage).mockReturnValueOnce(oldRead).mockResolvedValueOnce({ post: current });
  const { result, rerender } = renderHook(({ routeSlug }) => binding.useWiredPageEditor({ routeSlug }), { initialProps: { routeSlug: "old-id" } });
  rerender({ routeSlug: "new" });
  await waitFor(() => expect(result.current.page).toEqual(current));
  await act(async () => {
    if (outcome === "resolve") resolve({ post: { ...editorPage, title: "Stale page" } });
    else reject(new Error("Old route failed"));
    await oldRead.catch(() => undefined);
  });
  expect(result.current).toMatchObject({ page: current, title: "Current page", slug: "new", error: null });
  expect(binding.deps.navigate.mock.calls).toEqual([]);
});

test("the mounted embed describer reads the latest plugin readiness after refresh", async () => {
  const binding = editorBinding();
  const getPage = vi.fn<PageEditorDependencies["port"]["getPage"]>().mockResolvedValueOnce({
    post: editorPage, pluginEmbeds: [{ plugin: "calendar", component: "signup", displayName: "Calendar", availability: "PLUGIN_DISABLED" }],
  }).mockResolvedValue({ post: { ...editorPage, version: 4 }, pluginEmbeds: [
    { plugin: "calendar", component: "signup", displayName: "Calendar", availability: "ready" },
  ] });
  binding.port.getPage = getPage;
  const { useWiredPageEditor } = bindPageEditorHooks({ hooks: binding.hooks, deps: {
    ...binding.deps, parseEmbedMarkerConfig: () => ({ config: { type: "plugin", plugin: "calendar", component: "signup" } }),
  } });
  const { result } = renderHook(() => useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(result.current.page).toEqual(editorPage));
  const marker = document.createElement("div");
  marker.setAttribute("data-embed-config", "plugin marker");
  const describe = result.current.embedPlaceholderDescriber;
  expect(describe(marker)).toEqual({ kindLabel: "Calendar", identityLabel: "signup — plugin off: visitors see your fallback",
    guidanceLabel: "Preview shows the current button or your fallback. Static exports always use your fallback." });
  act(() => binding.refresh());
  await waitFor(() => expect(result.current.page?.version).toBe(4));
  expect(result.current.embedPlaceholderDescriber).toBe(describe);
  expect(describe(marker)?.identityLabel).toBe("signup — configured: check Preview");
});

test("a failed Load latest preserves local edits and reports the localized reread failure", async () => {
  const binding = editorBinding();
  const { result } = renderHook(() => binding.usePageEditor({ routeSlug: "page", deps: {
    ...binding.deps, locale: "es", t: ({ locale, key }) => `${locale}: ${key}`,
  } }));
  await waitFor(() => expect(result.current.page).toEqual(editorPage));
  act(() => result.current.setHtml("<p>Keep this draft</p>"));
  binding.external({ ...editorPage, version: 4 });
  act(() => binding.refresh());
  await waitFor(() => expect(result.current.pendingExternalVersion).toBe(4));
  vi.mocked(binding.port.getPage).mockRejectedValueOnce(new Error("read unavailable"));
  await act(() => result.current.loadExternalChange());
  expect(result.current).toMatchObject({ page: editorPage, html: "<p>Keep this draft</p>", dirty: true, pendingExternalVersion: 4,
    error: "es: could not re-read the current version — your changes are still here, try again" });
  expect(binding.port.getPage).toHaveBeenLastCalledWith({ routeSlug: "page-id" });
});

test("restoring a document draft changes metadata while retaining the HTML working copy", async () => {
  const binding = editorBinding();
  const baseline = binding.hooks.useStandingDraftAutosave({ port: binding.port, entryId: null, enabled: false });
  const dismissRecoverable = vi.fn();
  binding.hooks.useStandingDraftAutosave = () => ({ ...baseline, dismissRecoverable, recoverableDraft: {
    bodyFormat: "doc", bodyJson: { type: "doc", content: [] }, title: "Recovered metadata", slug: "recovered",
    baseVersion: 3, savedAt: editorPage.updatedAt, savedByPrincipalId: "owner",
  } });
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(result.current.page).toEqual(editorPage));
  act(() => result.current.restoreRecoveredDraft());
  expect(result.current).toMatchObject({ title: "Recovered metadata", slug: "recovered", html: "<p>saved</p>", contentRevision: 0 });
  expect(dismissRecoverable.mock.calls).toEqual([[]]);
});

test("restoring without a recoverable draft leaves the working copy intact", async () => {
  const binding = editorBinding();
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(result.current.page).toEqual(editorPage));
  act(() => result.current.setTitle("Keep local title"));
  act(() => result.current.restoreRecoveredDraft());
  expect(result.current).toMatchObject({ title: "Keep local title", slug: "page", html: "<p>saved</p>", contentRevision: 0 });
});

test("successful canvas flush permits a template change and a declined back action keeps the editor open", async () => {
  const binding = editorBinding();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  try {
    const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
    await waitFor(() => expect(result.current.page).toEqual(editorPage));
    result.current.interactiveEditorRef.current = { flush: async () => "<p>Unsaved canvas</p>" };
    await act(async () => result.current.setTemplateChoice("article.html"));
    expect(result.current.templateChoice).toBe("article.html");
    const preventDefault = vi.fn();
    await act(() => result.current.onBackLinkClick({ preventDefault }));
    expect(preventDefault.mock.calls).toEqual([[]]);
    expect(confirm.mock.calls).toEqual([["You have unsaved changes. Leave without saving?"]]);
    expect(result.current.html).toBe("<p>Unsaved canvas</p>");
    expect(binding.deps.navigate.mock.calls).toEqual([]);
  } finally { confirm.mockRestore(); }
});

test("dev-mode refresh applies the external body and bumps the canvas revision", async () => {
  const binding = editorBinding();
  const { useWiredPageEditor } = bindPageEditorHooks({ hooks: binding.hooks, deps: { ...binding.deps, isDevMode: true } });
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  const now = vi.spyOn(performance, 'now').mockReturnValue(42.4);
  try {
    const { result } = renderHook(() => useWiredPageEditor({ routeSlug: 'page' }));
    await waitFor(() => expect(result.current.page).toEqual(editorPage));
    const fresh = { ...editorPage, version: 4, bodyHtml: '<p>External body</p>' };
    binding.external(fresh);
    act(() => binding.refresh());
    await waitFor(() => expect(result.current.page).toEqual(fresh));
    expect(result.current).toMatchObject({ html: '<p>External body</p>', draftHtml: '<p>External body</p>', contentRevision: 1, dirty: false });
    expect(info.mock.calls).toEqual([['[page-editor] interactive', { phase: 'contentRevision:increment', ms: 42 }]]);
  } finally { now.mockRestore(); info.mockRestore(); }
});

test.each([undefined, '<p>saved</p>'])("a canvas with unchanged body %s leaves freely without prompting or claiming untracked edits", async body => {
  const binding = editorBinding();
  const confirm = vi.spyOn(window, 'confirm');
  try {
    const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: 'page' }));
    await waitFor(() => expect(result.current.page).toEqual(editorPage));
    result.current.interactiveEditorRef.current = { flush: async () => body };
    const preventDefault = vi.fn();
    await act(() => result.current.onBackLinkClick({ preventDefault }));
    expect(preventDefault.mock.calls).toEqual([[]]);
    expect(confirm.mock.calls).toEqual([]);
    expect(binding.deps.navigate.mock.calls).toEqual([['/pages']]);
  } finally { confirm.mockRestore(); }
});

test("an HTML recovery draft without a body restores metadata without erasing the saved source", async () => {
  const binding = editorBinding();
  const baseline = binding.hooks.useStandingDraftAutosave({ port: binding.port, entryId: null, enabled: false });
  const dismissRecoverable = vi.fn();
  binding.hooks.useStandingDraftAutosave = () => ({ ...baseline, dismissRecoverable, recoverableDraft: {
    bodyFormat: 'html', title: 'Recovered metadata only', slug: 'metadata-only',
    baseVersion: 3, savedAt: editorPage.updatedAt, savedByPrincipalId: 'owner',
  } });
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: 'page' }));
  await waitFor(() => expect(result.current.page).toEqual(editorPage));
  act(() => result.current.restoreRecoveredDraft());
  expect(result.current).toMatchObject({ title: 'Recovered metadata only', slug: 'metadata-only', html: '<p>saved</p>', contentRevision: 0 });
  expect(dismissRecoverable.mock.calls).toEqual([[]]);
});

test("publishes the loaded page basis and reads live HTML selection after an edit", async () => {
  const fixture = editorBinding();
  const useAgentScreenEntry = vi.fn<PageEditorDependencies["hooks"]["useAgentScreenEntry"]>();
  const binding = bindPageEditorHooks({ hooks: { ...fixture.hooks, useAgentScreenEntry }, deps: fixture.deps });
  const Editor = bindPageEditor(editorViewFixture({ binding: { ...fixture, ...binding } }));
  render(<Editor slug="page" />);
  const tab = await screen.findByRole("tab", { name: "HTML" });
  const current = () => useAgentScreenEntry.mock.lastCall?.[0];
  expect(current()?.entry).toMatchObject({ id: "page-id", kind: "page" });
  const initial = current()?.readEditor?.();
  expect(initial).toMatchObject({ mode: "preview", savedVersion: editorPage.version });
  await userEvent.setup().click(tab);
  const source = screen.getByLabelText<HTMLTextAreaElement>("Page HTML");
  fireEvent.change(source, { target: { value: "<p>new working copy</p>" } });
  const read = current()!.readEditor!;
  source.setSelectionRange(3, 6);
  const edited = read();
  expect(edited).toMatchObject({ mode: "html", savedVersion: editorPage.version });
  expect(edited?.draftRevision).toBeGreaterThan(initial?.draftRevision as number);
  expect(edited?.selection).toEqual({ source: "html", start: 3, end: 6, text: "new" });
  source.setSelectionRange(7, 14);
  expect(read()?.selection).toEqual({ source: "html", start: 7, end: 14, text: "working" });
});
