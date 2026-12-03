// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentHandle } from "@jini-ai/core/agent-handles";
import { PageBodyWriteError, applySavedPage, applySaveFailure, writePage } from "@jini-ai/cms/react/pages/hooks/page-editor-save";
import { bindPageEditor } from "../PageEditor.js";
import { bindPageEditorHooks } from "../hooks/use-page-editor.hooks.js";
import { bindPageEditorHost, type PageEditorHostBinding } from "../page-editor-host.js";
import { bindPageEditorHostHooks, type PageEditorHostHooksBinding } from "../hooks/page-editor-host.hooks.js";
import {
  buildPageAutosaveDraft, buildPageSavePlan, pageAcceptsHtmlBody, pageAutosaveStaleBasisMessage,
  pageDirtyGuardBaseline, pageEditableHtml, pagePartialSaveMessage, pagePreviewFormTarget,
  pageRefreshMayHaveUnsavedEdits, pageSaveSuccessMessage, pageUnchangedSaveMessage,
  pageVersionConflictMessage, pickerValueToChoice, PAGE_PREVIEW_IFRAME_SANDBOX, THEME_DEFAULT_SENTINEL,
} from "../page-editor-rules.js";
import { createEmbedPlaceholderDescriber, isProtectedEmbedElement } from "../lib/embed-placeholder.js";
import { pagePreviewYoutubeIds } from "../lib/page-preview-youtube.js";
import { prettifyHtml } from "../lib/prettify-html.js";

// These assertions moved with the dependency assembly from the host's binding suite. Actual
// controller and rendering behavior stays covered by y5-page-editor and the host integration tests.
vi.mock("../PageEditor.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../PageEditor.js")>();
  return { ...actual, bindPageEditor: vi.fn(actual.bindPageEditor) };
});
vi.mock("../hooks/use-page-editor.hooks.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../hooks/use-page-editor.hooks.js")>();
  return { ...actual, bindPageEditorHooks: vi.fn(actual.bindPageEditorHooks) };
});

function viewHost(_required = {}, _optional = {}): PageEditorHostBinding {
  return {
    hooks: {
      usePageEditorHook: vi.fn(), useTabBarKeyboardHook: vi.fn(), useThemePreviewFrameHook: vi.fn(),
      usePreviewEmbedIds: vi.fn(), useWiredTermPicker: vi.fn(), useTermListReveal: vi.fn(),
    },
    kit: {
      DevicePreviewFrame: vi.fn(), DevicePreviewToggle: vi.fn(), ViewTemplateButton: vi.fn(), TermPicker: vi.fn(),
      Icon: vi.fn(), InteractiveHtmlEditor: vi.fn(), WiredThemePreviewReloadButton: vi.fn(),
      SuggestInput: vi.fn(), TemplateSourceModal: vi.fn(), PageExternalChangeBanner: vi.fn(),
    },
    deps: {
      devicePreviewWidths: { desktop: 1440, tablet: 800, mobile: 360 },
      siteUrl: vi.fn(), pagePublicPath: vi.fn(), pagePickerValue: vi.fn(), resolveTabBarTabIndex: vi.fn(),
      standingDraftRecoveryMessage: vi.fn(), pageEditorSurface: vi.fn(), videoLink: vi.fn(), isDevMode: false,
      pageExternalChangeBindings: { agentHandle, copy: {
        messageKey: "Changed", regionAgentLabel: "Outside change", loadLatestAgentLabel: "Load", keepEditsAgentLabel: "Keep",
      } },
    },
  };
}

function hooksHost(_required = {}, _optional = {}): PageEditorHostHooksBinding {
  return {
    hooks: {
      useDevicePreviewDevice: vi.fn(), usePreviewPaneWidth: vi.fn(), useAgentScreenEntry: vi.fn(),
      useExternalEntryRefresh: vi.fn(), useContentRefreshSubscription: vi.fn(),
      useCachedLoader: vi.fn(), useInvalidate: vi.fn(), useFetchMutation: vi.fn(), useLocaleHook: vi.fn(),
      useDirtyGuard: vi.fn(), useSettlementGeneration: vi.fn(), useStandingDraftAutosave: vi.fn(),
      useWiredInteractiveEditorFlush: vi.fn(), useWiredEditorHtmlJump: vi.fn(), useThemeCanvasStyling: vi.fn(),
    },
    deps: {
      isUnexpectedServerFailure: vi.fn(), unchangedSaveHandlers: vi.fn(), slugRedirectPath: vi.fn(), editorTemplateOptions: vi.fn(),
      port: {
        getPage: vi.fn(), getPresentation: vi.fn(), updatePageHtml: vi.fn(), updatePost: vi.fn(),
        deletePage: vi.fn(), templatePreviewUrl: vi.fn(), putAutosave: vi.fn(), getAutosave: vi.fn(), discardAutosave: vi.fn(),
      },
      themeCanvasPort: { fetchThemeTokens: vi.fn(), fetchTemplateMarkup: vi.fn(), warmStylesheet: vi.fn() },
      t: vi.fn(), HOME_PAGE_HANDLE: "root", PAGES_RESOURCE: "documents", pageAdminPath: vi.fn(),
      resolveCanvasTemplateChoice: vi.fn(), isDevMode: false, writePage, PageBodyWriteError,
      applySavedPage, applySaveFailure, readVersionConflict: vi.fn(), embedMarkerTarget: vi.fn(), parseEmbedMarkerConfig: vi.fn(),
      setTimeout, clearTimeout, document, window,
    },
    navigate: vi.fn(),
  };
}

beforeEach(() => { vi.clearAllMocks(); });

describe("page editor dependency assembly", () => {
  it("preserves injected taxonomy hooks, browser chrome and custom preview widths alongside page rules", () => {
    const host = viewHost();
    expect(bindPageEditorHost(host)).toBeTypeOf("function");
    expect(bindPageEditor).toHaveBeenCalledWith({
      hooks: host.hooks, kit: expect.objectContaining(host.kit),
      deps: expect.objectContaining({
        ...host.deps, pickerValueToChoice, THEME_DEFAULT_SENTINEL, pageAutosaveStaleBasisMessage,
        pageVersionConflictMessage,
        isProtectedEmbedElement, pagePreviewYoutubeIds, previewIframeSandbox: PAGE_PREVIEW_IFRAME_SANDBOX,
      }),
    });
  });

  it("preserves injected shell hooks, browser rules and APIs alongside the original page rules", () => {
    const host = hooksHost();
    bindPageEditorHostHooks(host);
    expect(bindPageEditorHooks).toHaveBeenCalledWith({
      hooks: host.hooks,
      deps: expect.objectContaining({
        ...host.deps, prettifyHtml, pageDirtyGuardBaseline,
        pageRefreshMayHaveUnsavedEdits, pageEditableHtml, pageAcceptsHtmlBody,
        createEmbedPlaceholderDescriber,
        pagePreviewFormTarget, buildPageAutosaveDraft, buildPageSavePlan, pagePartialSaveMessage,
        pageSaveSuccessMessage, pageUnchangedSaveMessage,
      }),
    });
  });

  it("passes router options only when supplied by the editor", () => {
    const host = hooksHost();
    bindPageEditorHostHooks(host);
    const { navigate } = vi.mocked(bindPageEditorHooks).mock.calls[0]![0].deps;
    navigate("/documents");
    navigate("/documents/renamed", { replace: true });
    navigate("/documents/plain", {});
    expect(vi.mocked(host.navigate).mock.calls).toEqual([
      [{ routePath: "/documents" }],
      [{ routePath: "/documents/renamed" }, { replace: true }],
      [{ routePath: "/documents/plain" }, {}],
    ]);
  });
});
