// @vitest-environment jsdom
import { writePage, PageBodyWriteError } from "@jini-ai/cms/react/pages/hooks/page-editor-save";
import type { ReactNode, ComponentProps } from "react";
import userEvent from "@testing-library/user-event";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach } from "vitest";
import { PagePreview } from "../PageEditorPreview.js";
import { PageAutosaveStaleBanner, PageEditorNotices, PageEditorNoticesSection, PageVersionConflictBanner } from "../PageEditorNotices.js";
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

import { useMemo } from "react";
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
import { PageEditorActions, PageEditorToolbarEnd } from "../PageEditorChrome.js";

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
  const navigate = vi.fn<PageEditorDependencies["navigate"]>();
  const deps: Omit<PageEditorDependencies, "locale" | "hooks"> & { navigate: typeof navigate } = {
    port, themeCanvasPort: { fetchThemeTokens: async () => ({}), fetchTemplateMarkup: async () => "", warmStylesheet: async () => {} },
    navigate, t: ({ key }: { key: string }) => key, HOME_PAGE_HANDLE: "home", PAGES_RESOURCE: "pages",
    pageAdminPath: ({ slug }: { slug: string }) => `/pages/${slug}`, resolveCanvasTemplateChoice: ({ templateChoice }: { templateChoice: string | null }) => templateChoice, isDevMode: false,
    parseEmbedMarkerConfig: () => ({ problem: "none" }), embedMarkerTarget: () => undefined,
    prettifyHtml, unchangedSaveHandlers, pageDirtyGuardBaseline, pageRefreshMayHaveUnsavedEdits,
    pageEditableHtml, pageAcceptsHtmlBody, createEmbedPlaceholderDescriber, slugRedirectPath,
    editorTemplateOptions, pagePreviewFormTarget, buildPageAutosaveDraft, buildPageSavePlan,
    pagePartialSaveMessage, pageSaveSuccessMessage, pageUnchangedSaveMessage,
    writePage, applySavedPage, applySaveFailure, PageBodyWriteError, readVersionConflict,
    isUnexpectedServerFailure: () => false, setTimeout, clearTimeout, document, window,
  };
  const binding = bindPageEditorHooks({ hooks, deps });
  return { ...binding, port, deps, hooks, scheduleAutosave, refresh: () => refresh(), external: (next: AdminPost) => { saved = next; } };
}

/** Lightweight host slots around the real editor controller; no rich editor or network. */
function editorScreen({ binding }: { binding: ReturnType<typeof editorBinding> }): Omit<PageEditorProps, "slug"> {
  return {
    hooks: {
      usePageEditorHook: binding.useWiredPageEditor, useTabBarKeyboardHook: () => ({ onKeyDown: () => {} }),
      useThemePreviewFrameHook: required => ({ ...required, revision: 0 }), usePreviewEmbedIds: () => [],
      useWiredTermPicker: vi.fn(), useTermListReveal: vi.fn(),
    },
    kit: {
      Icon: () => null, InteractiveHtmlEditor: () => null, TermPicker: () => null, SuggestInput: () => null,
      ConfirmDialog: ({ open, title, body, onConfirm, onCancel, confirmLabel }) => open ? <div role="dialog" aria-label={title}>
        {body}<button onClick={onCancel}>Cancel</button><button onClick={onConfirm}>{confirmLabel}</button>
      </div> : null,
      DevicePreviewFrame: ({ children }) => <div>{children}</div>, DevicePreviewToggle: () => null,
      ViewTemplateButton: ({ disabled, onClick }) => <button disabled={disabled} onClick={onClick}>Inspect template</button>,
      WiredThemePreviewReloadButton: () => <button>Reload preview</button>, TemplateSourceModal: () => null,
      PageExternalChangeBanner: ({ onLoadLatest }) => <button onClick={onLoadLatest}>Load external version</button>,
    },
    deps: {
      siteUrl: ({ path }) => path, pagePublicPath: ({ slug }) => `/${slug}`,
      pagePickerValue: ({ templateChoice }) => templateChoice ?? THEME_DEFAULT_SENTINEL,
      pickerValueToChoice, THEME_DEFAULT_SENTINEL, resolveTabBarTabIndex: ({ activeId, tab }) => activeId === tab.id ? 0 : -1,
      standingDraftRecoveryMessage: () => "Recover draft", pageAutosaveStaleBasisMessage, pageVersionConflictMessage,
      pageExternalChangeBindings: { agentHandle, copy: { messageKey: "changed", regionAgentLabel: "changed", loadLatestAgentLabel: "load", keepEditsAgentLabel: "keep" } },
      pageEditorSurface, devicePreviewWidths: DEVICE_PREVIEW_WIDTHS, isProtectedEmbedElement, pagePreviewYoutubeIds,
      previewIframeSandbox: PAGE_PREVIEW_IFRAME_SANDBOX, videoLink: ({ id }) => id, isDevMode: false,
    },
  };
}

test("a save error on a loaded page keeps the editor and its working HTML visible", async () => {
  const binding = editorBinding();
  vi.mocked(binding.port.updatePost).mockRejectedValueOnce(new Error("Metadata write refused"));
  const Editor = bindPageEditor(editorScreen({ binding }));
  const user = userEvent.setup();
  render(<Editor slug="page" />);
  await user.click(await screen.findByRole("tab", { name: "HTML" }));
  fireEvent.change(screen.getByLabelText("Page HTML"), { target: { value: "<p>keep my draft</p>" } });
  await user.click(screen.getByRole("button", { name: "Save •" }));
  expect(await screen.findByText("Metadata write refused")).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Page title" })).toHaveValue("Page");
  expect(screen.getByLabelText("Page HTML")).toHaveValue("<p>keep my draft</p>");
  expect(binding.port.updatePageHtml).not.toHaveBeenCalled();
});

test("editor header normalizes pasted title lines, blocks Enter and edits the slug without changing the live link", async () => {
  const binding = editorBinding();
  const screenProps = editorScreen({ binding });
  const keyboard = vi.fn<PageEditorProps["hooks"]["useTabBarKeyboardHook"]>(() => ({ onKeyDown: () => {} }));
  screenProps.hooks.useTabBarKeyboardHook = keyboard;
  const Editor = bindPageEditor(screenProps);
  const user = userEvent.setup();
  render(<Editor slug="page" />);
  const title = await screen.findByRole("textbox", { name: "Page title" });
  await user.click(title);
  await user.clear(title);
  await user.paste("Local\r\nheadline\ncontinued");
  expect(title).toHaveValue("Local headline continued");
  await user.keyboard("{Enter}!");
  expect(title).toHaveValue("Local headline continued!");
  const slug = screen.getByRole("textbox", { name: "URL slug" });
  await user.clear(slug);
  await user.type(slug, "renamed");
  expect(slug).toHaveValue("renamed");
  expect(screen.getByRole("link", { name: "view ↗" })).toHaveAttribute("href", "/page");
  const locationBefore = window.location.href;
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  try {
    await user.click(screen.getByRole("link", { name: "Back: Pages" }));
    expect(confirm.mock.calls).toEqual([["You have unsaved changes. Leave without saving?"]]);
    expect(window.location.href).toBe(locationBefore);
    expect(title).toHaveValue("Local headline continued!");
  } finally { confirm.mockRestore(); }
  await user.click(screen.getByRole("tab", { name: "HTML" }));
  expect(screen.getByRole("textbox", { name: "Page HTML" })).toBeVisible();
  act(() => keyboard.mock.lastCall![0].onChange("preview"));
  expect(screen.getByTitle("Page preview")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Save •" }));
  await waitFor(() => expect(binding.port.updatePost).toHaveBeenCalledWith({ target: { id: "page-id" }, patch: {
    title: "Local headline continued!", slug: "renamed", status: "draft", templateChoice: null, expectedVersion: 3,
  } }));
  expect(binding.deps.navigate.mock.calls).toEqual([["/pages/renamed", { replace: true }]]);
});

test("publish and trash controls dispatch distinct actions and cancelling trash keeps the page", async () => {
  const binding = editorBinding();
  const deletePage = vi.fn<typeof binding.port.deletePage>(async () => ({ post: editorPage }));
  binding.port.deletePage = deletePage;
  const Editor = bindPageEditor(editorScreen({ binding }));
  const user = userEvent.setup();
  render(<Editor slug="page" />);
  await user.click(await screen.findByRole("button", { name: "Publish" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Publish" })).toBeNull());
  expect(vi.mocked(binding.port.updatePost).mock.calls[0]).toEqual([{ target: { id: "page-id" }, patch: {
    title: "Page", slug: "page", status: "published", templateChoice: null, expectedVersion: 3,
  } }]);
  await user.click(screen.getByRole("button", { name: "Delete" }));
  expect(screen.getByRole("dialog", { name: "Move to trash?" })).toBeVisible();
  expect(deletePage.mock.calls).toEqual([]);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(deletePage.mock.calls).toEqual([]);
  expect(binding.deps.navigate.mock.calls).toEqual([]);
});

test("action feedback displays errors and messages while status changes stay explicit", async () => {
  const user = userEvent.setup();
  const props = { dirty: true, message: "Saved at 10:42", error: "Later save refused", status: "draft" as const, saving: true,
    setStatus: vi.fn(), onPublish: vi.fn(), onSave: vi.fn(), onDeleteClick: vi.fn(), t: (key: string) => key };
  const view = render(<PageEditorActions {...props} />);
  expect(screen.getByText("Saved at 10:42")).toBeVisible();
  expect(screen.getByText("Later save refused")).toBeVisible();
  expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Publish" }));
  expect(props.onPublish.mock.calls).toEqual([]);
  await user.selectOptions(screen.getByRole("combobox", { name: "Status" }), "published");
  expect(props.setStatus.mock.calls).toEqual([["published"]]);
  view.rerender(<PageEditorActions {...props} saving={false} message={null} error={null} />);
  await user.click(screen.getByRole("button", { name: "Save •" }));
  expect(props.onSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "click" }));
  expect(screen.queryByText("Later save refused")).toBeNull();
});

test("template toolbar explains an empty theme and omits template controls for document pages", () => {
  const { kit, deps } = editorScreen({ binding: editorBinding() });
  const props = { kit, deps, view: "html" as const, bodyFormat: "html" as const, availableTemplates: [],
    templateChoice: null, setTemplateChoice: vi.fn(), onViewTemplateClick: vi.fn(), t: (key: string) => key };
  const view = render(<PageEditorToolbarEnd {...props} />);
  expect(screen.getByRole("combobox", { name: "Template" })).toBeDisabled();
  expect(screen.getByRole("option", { name: "No templates for this theme" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Inspect template" })).toBeDisabled();
  view.rerender(<PageEditorToolbarEnd {...props} view="preview" bodyFormat="doc" />);
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.queryByRole("button", { name: "Inspect template" })).toBeNull();
  expect(screen.getByRole("button", { name: "Reload preview" })).toBeVisible();
});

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
      pagePickerValue: ({ templateChoice }) => templateChoice ?? "host-default",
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
  fireEvent.change(screen.getByLabelText("Template"), { target: { value: "" } });
  expect(view.deps.pickerValueToChoice).toHaveBeenLastCalledWith({ value: "" });
  await waitFor(() => expect(current.value?.templateChoice).toBe(""));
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
  vi.mocked(binding.port.updatePost).mockRejectedValueOnce(conflict);
  const editor = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(editor.result.current.page).toEqual(editorPage));
  act(() => { editor.result.current.setTitle("Local headline"); editor.result.current.setHtml("<p>local copy</p>"); });
  await act(() => editor.result.current.save("published"));
  expect(editor.result.current.saveConflict).toEqual({ expectedVersion: 3, currentVersion: 8, attemptedStatus: "published" });
  expect(binding.port.updatePageHtml).not.toHaveBeenCalled();

  vi.mocked(binding.port.getPage).mockRejectedValueOnce(new Error("read refused"));
  await act(() => editor.result.current.saveOverwritingConflict());
  expect(editor.result.current.error).toBe("could not re-read the current version — your changes are still here, try again");
  expect(editor.result.current.html).toBe("<p>local copy</p>");
  expect(binding.port.updatePost).toHaveBeenCalledTimes(1);

  binding.external({ ...editorPage, version: 8, title: "Remote headline", bodyHtml: "<p>remote copy</p>" });
  await act(() => editor.result.current.saveOverwritingConflict());
  expect(vi.mocked(binding.port.getPage).mock.lastCall).toEqual([{ routeSlug: "page-id" }]);
  expect(vi.mocked(binding.port.updatePost).mock.lastCall?.[0]).toMatchObject({
    target: { id: "page-id" }, patch: { title: "Local headline", expectedVersion: 8, status: "published" },
  });
  expect(binding.port.updatePageHtml).toHaveBeenCalledWith({ id: "page-id", expectedVersion: 9, html: "<p>local copy</p>" });
  expect(editor.result.current.status).toBe("published");
  expect(editor.result.current.saveConflict).toBeNull();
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

const canonicalPageId = "11111111-1111-4111-8111-111111111111";
test.each([
  { slug: "/", route: canonicalPageId, redirect: "/pages/home" },
  { slug: "/", route: "home", redirect: null },
  { slug: "home", route: canonicalPageId, redirect: null },
  { slug: "renamed", route: canonicalPageId, redirect: "/pages/renamed" },
])("loading $slug via $route preserves canonical root and reserved-slug identities", async ({ slug, route, redirect }) => {
  const page = { ...editorPage, id: canonicalPageId, slug, templateChoice: "landing.html" };
  const binding = editorBinding({ page });
  binding.deps.pageAdminPath = ({ slug }) => slug === "/" ? "/pages/home" : `/pages/${slug}`;
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: route }));
  await waitFor(() => expect(result.current.page).toEqual(page));
  expect(result.current.templateChoice).toBe("landing.html");
  expect(binding.deps.navigate.mock.calls).toEqual(redirect ? [[redirect, { replace: true }]] : []);
});

test.each(["resolve", "reject"] as const)("a cancelled route's late %s does not replace the new page or show an error", async outcome => {
  const binding = editorBinding();
  let resolve!: (value: { post: AdminPost }) => void;
  let reject!: (reason: Error) => void;
  const pending = new Promise<{ post: AdminPost }>((yes, no) => { resolve = yes; reject = no; });
  vi.mocked(binding.port.getPage).mockReturnValueOnce(pending);
  const { result, rerender } = renderHook(({ routeSlug }) => binding.useWiredPageEditor({ routeSlug }), { initialProps: { routeSlug: "old" } });
  rerender({ routeSlug: "page" });
  await waitFor(() => expect(result.current.page).toEqual(editorPage));
  act(() => result.current.setTitle("Current route draft"));
  await act(async () => {
    if (outcome === "resolve") resolve({ post: { ...editorPage, id: "old-id", title: "Old response" } });
    else reject(new Error("Old route unavailable"));
    await pending.catch(() => undefined);
  });
  expect(result.current.page).toEqual(editorPage);
  expect(result.current.title).toBe("Current route draft");
  expect(result.current.error).toBeNull();
  expect(binding.deps.navigate.mock.calls).toEqual([]);
});

test("unloaded editor actions make no writes and recovering with no draft keeps an empty working copy", async () => {
  const binding = editorBinding();
  let resolve!: (value: { post: AdminPost }) => void;
  vi.mocked(binding.port.getPage).mockReturnValueOnce(new Promise(yes => { resolve = yes; }));
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  expect(result.current.page).toBeNull();
  await act(async () => {
    await result.current.save(); await result.current.saveOverwritingConflict(); await result.current.remove();
    result.current.restoreRecoveredDraft();
  });
  expect(result.current).toMatchObject({ page: null, title: "", html: "", saving: false, deleting: false, error: null });
  expect(vi.mocked(binding.port.updatePost).mock.calls).toEqual([]);
  expect(binding.deps.navigate.mock.calls).toEqual([]);
  await act(async () => { resolve({ post: editorPage }); });
  expect(result.current.page).toEqual(editorPage);
});

test.each([
  { outcome: "resolve", oldSettlesFirst: true }, { outcome: "reject", oldSettlesFirst: true },
  { outcome: "resolve", oldSettlesFirst: false }, { outcome: "reject", oldSettlesFirst: false },
])("only the newest save owns feedback ($outcome, old first: $oldSettlesFirst)", async ({ outcome, oldSettlesFirst }) => {
  const doc = { ...editorPage, bodyFormat: "doc" as const, bodyHtml: null };
  const binding = editorBinding({ page: doc });
  let resolveOld!: (value: { post: AdminPost }) => void;
  let rejectOld!: (reason: Error) => void;
  let resolveNew!: (value: { post: AdminPost }) => void;
  const old = new Promise<{ post: AdminPost }>((yes, no) => { resolveOld = yes; rejectOld = no; });
  const latest = new Promise<{ post: AdminPost }>(yes => { resolveNew = yes; });
  vi.mocked(binding.port.updatePost).mockReturnValueOnce(old).mockReturnValueOnce(latest);
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(result.current.page).toEqual(doc));
  act(() => result.current.setTitle("First edit"));
  let first!: Promise<void>;
  await act(async () => { first = result.current.save(); });
  act(() => result.current.setTitle("Latest edit"));
  let second!: Promise<void>;
  await act(async () => { second = result.current.save(); });
  expect(binding.port.updatePost).toHaveBeenCalledTimes(2);
  const settleOld = () => outcome === "resolve"
    ? resolveOld({ post: { ...doc, title: "First edit", version: 4 } }) : rejectOld(new Error("Old write refused"));
  if (oldSettlesFirst) {
    await act(async () => { settleOld(); await first; });
    expect(result.current).toMatchObject({ saving: true, page: doc, error: null, message: null, title: "Latest edit" });
  }
  const updated = { ...doc, title: "Latest edit", version: 5 };
  await act(async () => { resolveNew({ post: updated }); await second; });
  const feedback = result.current.message;
  expect(feedback).toMatch(/saved/i);
  if (!oldSettlesFirst) await act(async () => { settleOld(); await first; });
  expect(result.current).toMatchObject({ page: updated, saving: false, title: "Latest edit", error: null, message: feedback });
  expect(binding.deps.navigate.mock.calls).toEqual([]);
});

test("loading an outside version reports a reread failure and keeps the local draft retryable", async () => {
  const binding = editorBinding();
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(result.current.page).toEqual(editorPage));
  act(() => result.current.setHtml("<p>Local edit</p>"));
  binding.external({ ...editorPage, version: 8, bodyHtml: "<p>Outside edit</p>" });
  await act(async () => { binding.refresh(); });
  await waitFor(() => expect(result.current.pendingExternalVersion).toBe(8));
  vi.mocked(binding.port.getPage).mockRejectedValueOnce(new Error("offline"));
  await act(() => result.current.loadExternalChange());
  expect(result.current.error).toBe("could not re-read the current version — your changes are still here, try again");
  expect(result.current.html).toBe("<p>Local edit</p>");
  expect(result.current.page?.version).toBe(3);
  await act(() => result.current.loadExternalChange());
  expect(result.current.html).toBe("<p>Outside edit</p>");
  expect(result.current.page?.version).toBe(8);
  expect(result.current.pendingExternalVersion).toBeNull();
});

test("notice section forwards overwrite and external-load actions and suppresses a duplicate stale-basis notice", async () => {
  const binding = editorBinding();
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(result.current.page).toEqual(editorPage));
  const saveOverwritingConflict = vi.fn(async () => {});
  const loadExternalChange = vi.fn(async () => {});
  const draft = { bodyFormat: "html" as const, bodyHtml: "<p>Local draft</p>", title: "Local", slug: "local", baseVersion: 3 };
  const props = editorScreen({ binding });
  const editor = { ...result.current, saveOverwritingConflict, loadExternalChange, autosaveStaleBasis: { baseVersion: 3, draft },
    saveConflict: { expectedVersion: 3, currentVersion: 8, attemptedStatus: undefined } };
  const staleMessage = vi.fn(pageAutosaveStaleBasisMessage);
  props.deps.pageAutosaveStaleBasisMessage = staleMessage;
  const view = render(<PageEditorNoticesSection {...props} page={editorPage} editor={editor} />);
  const user = userEvent.setup();
  expect(staleMessage.mock.calls).toEqual([]);
  await user.click(screen.getByRole("button", { name: "Replace their version" }));
  await user.click(screen.getByRole("button", { name: "Load latest" }));
  expect(saveOverwritingConflict.mock.calls).toEqual([[]]);
  expect(loadExternalChange.mock.calls).toEqual([[]]);
  view.rerender(<PageEditorNoticesSection {...props} page={editorPage} editor={{ ...editor, saveConflict: null }} />);
  expect(screen.queryByRole("button", { name: "Replace their version" })).toBeNull();
  expect(staleMessage).toHaveBeenCalledExactlyOnceWith({ baseVersion: 3, draft, t: editor.t });
});

test("document-format preview forwards the loaded structured body instead of treating it as HTML", async () => {
  const bodyJson = { type: "doc", content: [{ type: "paragraph", text: "Legacy text" }] };
  const binding = editorBinding({ page: { ...editorPage, bodyFormat: "doc", bodyHtml: null, bodyJson } });
  const props = editorScreen({ binding });
  const readYoutubeIds = vi.fn(pagePreviewYoutubeIds);
  props.deps.pagePreviewYoutubeIds = readYoutubeIds;
  const Editor = bindPageEditor(props);
  render(<Editor slug="page" />);
  await screen.findByTitle("Page preview");
  expect(readYoutubeIds).toHaveBeenCalledWith({ html: "", bodyJson });
  expect(screen.queryByRole("combobox", { name: "Template" })).toBeNull();
});

test("a canvas serialization failure blocks overwrite and Back while preserving the last intact HTML", async () => {
  const binding = editorBinding();
  const failure = new Error("Cannot serialize this canvas");
  binding.hooks.useWiredInteractiveEditorFlush = ({ setHtml }) => useInteractiveEditorFlush({
    setHtml, isEditorSourceError: ({ error }) => error === failure, normalizeEmbedMarkerQuoting: ({ html }) => html, logger: { warn: () => {} },
  });
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(result.current.page).toEqual(editorPage));
  act(() => result.current.setHtml("<p>Intact local copy</p>"));
  result.current.interactiveEditorRef.current = { flush: async () => { throw failure; } };
  await act(() => result.current.saveOverwritingConflict());
  expect(result.current.error).toBe("Can't edit this source visually. Use HTML.");
  expect(result.current.html).toBe("<p>Intact local copy</p>");
  expect(vi.mocked(binding.port.updatePost).mock.calls).toEqual([]);
  const preventDefault = vi.fn();
  await act(() => result.current.onBackLinkClick({ preventDefault }));
  expect(preventDefault.mock.calls).toEqual([[]]);
  expect(binding.deps.navigate.mock.calls).toEqual([]);
  expect(result.current.html).toBe("<p>Intact local copy</p>");
});

test("a canvas serialization failure blocks a dirty page save without losing the working copy", async () => {
  const binding = editorBinding();
  const failure = new Error("Cannot serialize this canvas");
  binding.hooks.useWiredInteractiveEditorFlush = ({ setHtml }) => useInteractiveEditorFlush({
    setHtml, isEditorSourceError: ({ error }) => error === failure,
    normalizeEmbedMarkerQuoting: ({ html }) => html, logger: { warn: () => {} },
  });
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(result.current.page).toEqual(editorPage));
  act(() => {
    result.current.setTitle("Unsaved title");
    result.current.setHtml("<p>Intact local copy</p>");
  });
  const flush = vi.fn(async () => { throw failure; });
  result.current.interactiveEditorRef.current = { flush };
  await act(() => result.current.save("published"));
  expect(flush.mock.calls).toEqual([[]]);
  expect(result.current).toMatchObject({ title: "Unsaved title", html: "<p>Intact local copy</p>",
    error: "Can't edit this source visually. Use HTML.", saving: false });
  expect(binding.port.updatePost).not.toHaveBeenCalled();
  expect(binding.port.updatePageHtml).not.toHaveBeenCalled();
  expect((await binding.port.getPage({ routeSlug: "page" })).post).toEqual(editorPage);
});

test("Back without a mounted canvas prevents navigation only when the operator declines to lose edits", async () => {
  const binding = editorBinding();
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  try {
    const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
    await waitFor(() => expect(result.current.page).toEqual(editorPage));
    const preventDefault = vi.fn();
    await act(() => result.current.onBackLinkClick({ preventDefault }));
    expect(preventDefault.mock.calls).toEqual([]);
    expect(confirm.mock.calls).toEqual([]);
    act(() => result.current.setTitle("Local headline"));
    await act(() => result.current.onBackLinkClick({ preventDefault }));
    expect(preventDefault.mock.calls).toEqual([[]]);
    await act(() => result.current.onBackLinkClick({ preventDefault }));
    expect(preventDefault.mock.calls).toEqual([[]]);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(result.current.title).toBe("Local headline");
  } finally { confirm.mockRestore(); }
});

test("restoring a document draft changes its metadata without replacing the page's HTML or remounting its canvas", async () => {
  const binding = editorBinding();
  const autosave = binding.hooks.useStandingDraftAutosave({ port: binding.port, entryId: null, enabled: false });
  const dismissRecoverable = vi.fn();
  binding.hooks.useStandingDraftAutosave = () => ({ ...autosave, dismissRecoverable, recoverableDraft: {
    bodyFormat: "doc", bodyJson: { type: "doc", content: [] }, title: "Recovered title", slug: "recovered", baseVersion: 2,
    savedAt: editorPage.updatedAt, savedByPrincipalId: "previous-editor",
  } });
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(result.current.page).toEqual(editorPage));
  act(() => result.current.restoreRecoveredDraft());
  expect(result.current).toMatchObject({ title: "Recovered title", slug: "recovered", html: "<p>saved</p>", contentRevision: 0 });
  expect(dismissRecoverable.mock.calls).toEqual([[]]);
  expect(vi.mocked(binding.port.updatePost).mock.calls).toEqual([]);
});

test("the captured canvas describer reads current plugin readiness after an explicit page reload", async () => {
  const binding = editorBinding();
  const raw = '{"type":"plugin","plugin":"calendar","component":"booking"}';
  binding.deps.createEmbedPlaceholderDescriber = (required, options) => createEmbedPlaceholderDescriber({ ...required,
    parseEmbedMarkerConfig: ({ raw: value }) => value === raw ? { config: { type: "plugin", plugin: "calendar", component: "booking" } } : { problem: "Invalid fixture marker" },
  }, options);
  vi.mocked(binding.port.getPage).mockResolvedValueOnce({ post: editorPage, pluginEmbeds: [
    { plugin: "calendar", component: "booking", displayName: "Calendar", availability: "ready" },
  ] }).mockResolvedValueOnce({ post: { ...editorPage, version: 4 }, pluginEmbeds: [
    { plugin: "calendar", component: "booking", displayName: "Calendar", availability: "PLUGIN_DISABLED" },
  ] });
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(result.current.page).toEqual(editorPage));
  const describe = result.current.embedPlaceholderDescriber;
  const marker = document.createElement("div");
  marker.setAttribute("data-embed-config", raw);
  expect(describe(marker)).toEqual({ kindLabel: "Calendar", identityLabel: "booking — configured: check Preview",
    guidanceLabel: "Preview shows the current button or your fallback. Static exports always use your fallback." });
  await act(() => result.current.loadExternalChange());
  expect(result.current.page?.version).toBe(4);
  expect(result.current.embedPlaceholderDescriber).toBe(describe);
  expect(describe(marker)).toEqual({ kindLabel: "Calendar", identityLabel: "booking — plugin off: visitors see your fallback",
    guidanceLabel: "Preview shows the current button or your fallback. Static exports always use your fallback." });
});

test("replacing the read port on the same hydrated route retains typed edits and the saved baseline", async () => {
  const binding = editorBinding();
  const replacement = { ...binding.port, getPage: vi.fn(async () => ({ post: { ...editorPage, title: "New transport answer", version: 8 } })) };
  const { result, rerender } = renderHook(({ port }) => binding.usePageEditor({ routeSlug: "page", deps: {
    port, themeCanvasPort: binding.deps.themeCanvasPort, navigate: binding.deps.navigate, t: binding.deps.t, locale: "en",
  } }), { initialProps: { port: binding.port } });
  await waitFor(() => expect(result.current.page).toEqual(editorPage));
  act(() => result.current.setTitle("Unsaved local title"));
  rerender({ port: replacement });
  expect(result.current.page).toEqual(editorPage);
  expect(result.current.title).toBe("Unsaved local title");
  expect(result.current.dirty).toBe(true);
  expect(replacement.getPage.mock.calls).toEqual([]);
});

test("changing a template with a mounted canvas flushes its pending edit before adopting the new choice", async () => {
  const binding = editorBinding();
  const { result } = renderHook(() => binding.useWiredPageEditor({ routeSlug: "page" }));
  await waitFor(() => expect(result.current.page).toEqual(editorPage));
  act(() => result.current.setView("interactive"));
  const flush = vi.fn<() => Promise<string | undefined>>(async () => undefined).mockResolvedValueOnce("<p>Final canvas keystroke</p>");
  result.current.interactiveEditorRef.current = { flush };
  await act(async () => { result.current.setTemplateChoice("landing.html"); });
  expect(result.current.templateChoice).toBe("landing.html");
  expect(result.current.html).toBe("<p>Final canvas keystroke</p>");
  expect(result.current.dirty).toBe(true);
  await act(async () => { result.current.setView("preview"); });
  expect(result.current.view).toBe("preview");
  expect(result.current.html).toBe("<p>Final canvas keystroke</p>");
  expect(flush.mock.calls).toEqual([[], []]);
  expect(vi.mocked(binding.port.updatePost).mock.calls).toEqual([]);
});

test('development diagnostics identify surface changes and an applied external revision without logging each render', async () => {
  const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
  const now = vi.spyOn(performance, 'now').mockReturnValue(12.6);
  const binding = editorBinding();
  binding.deps.isDevMode = true;
  const props = editorScreen({ binding });
  props.deps.isDevMode = true;
  const Editor = bindPageEditor(props);
  const user = userEvent.setup();
  try {
    const mounted = render(<Editor slug="page" />);
    await waitFor(() => expect(screen.getByDisplayValue('Page')).toBeVisible());
    expect(debug.mock.calls).toEqual([['[page-editor] interactive', { phase: 'surface:preview', ms: 13 }]]);
    mounted.rerender(<Editor slug="page" />);
    expect(debug.mock.calls).toHaveLength(1);
    await user.click(screen.getByRole('tab', { name: 'HTML' }));
    expect(debug.mock.calls).toEqual([
      ['[page-editor] interactive', { phase: 'surface:preview', ms: 13 }],
      ['[page-editor] interactive', { phase: 'surface:html', ms: 13 }],
    ]);
    binding.external({ ...editorPage, title: 'Outside', version: 4, bodyHtml: '<p>Outside body</p>' });
    await act(async () => { binding.refresh(); });
    await waitFor(() => expect(screen.getByDisplayValue('Outside')).toBeVisible());
    expect(debug.mock.calls).toEqual([
      ['[page-editor] interactive', { phase: 'surface:preview', ms: 13 }],
      ['[page-editor] interactive', { phase: 'surface:html', ms: 13 }],
      ['[page-editor] interactive', { phase: 'contentRevision:increment', ms: 13 }],
    ]);
  } finally { cleanup(); now.mockRestore(); debug.mockRestore(); }
});
