// @vitest-environment jsdom
import { useState } from "react";
import { fireEvent, render } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { agentHandle } from "@jini-ai/core/agent-handles";
import { pageEditorSurface } from "@jini-ai/cms/react/pages/page-editor-rules";
import type { PageEditorProps } from "../PageEditor.js";
import { PageEditorActions, PageEditorHeader, PageEditorToolbarEnd } from "../PageEditorChrome.js";
import { createPageRouteRules } from "../page-route-rules.js";
import {
  THEME_DEFAULT_SENTINEL, PAGE_PREVIEW_IFRAME_SANDBOX, pickerValueToChoice,
  pageAutosaveStaleBasisMessage, pageVersionConflictMessage,
} from "../page-editor-rules.js";
import { isProtectedEmbedElement } from "../lib/embed-placeholder.js";
import { pagePreviewYoutubeIds } from "../lib/page-preview-youtube.js";
import { DEVICE_PREVIEW_WIDTHS } from "../../shell/components/DevicePreview/DevicePreview.hooks.js";

function chromeBindings(_required: Record<string, never>) {
  const rules = createPageRouteRules({ deps: {
    THEME_DEFAULT_SENTINEL, routeBase: "/pages", rootAlias: "home", shellNames: ["pages-default.html"],
    actions: { details: { key: "details", label: "Details" }, edit: { key: "edit", label: "Edit" } },
  } });
  const kit: PageEditorProps["kit"] = {
    Icon: () => null, ConfirmDialog: () => null, InteractiveHtmlEditor: () => null,
    DevicePreviewFrame: ({ children }) => <div>{children}</div>, DevicePreviewToggle: () => null,
    ViewTemplateButton: ({ disabled, onClick }) => <button disabled={disabled} onClick={onClick}>Inspect template</button>,
    WiredThemePreviewReloadButton: () => <button>Reload preview</button>,
    TermPicker: () => null, SuggestInput: () => null, TemplateSourceModal: () => null, PageExternalChangeBanner: () => null,
  };
  const deps: PageEditorProps["deps"] = {
    siteUrl: vi.fn(({ path }) => `https://site.example${path}`), pagePublicPath: ({ slug }) => `/${slug}`,
    pagePickerValue: rules.pagePickerValue, pickerValueToChoice, THEME_DEFAULT_SENTINEL,
    resolveTabBarTabIndex: ({ activeId, tab }) => activeId === tab.id ? 0 : -1,
    standingDraftRecoveryMessage: () => "Recovered draft",
    pageExternalChangeBindings: { agentHandle, copy: {
      messageKey: "changed", regionAgentLabel: "changed", loadLatestAgentLabel: "load", keepEditsAgentLabel: "keep",
    } },
    pageEditorSurface, pageAutosaveStaleBasisMessage, pageVersionConflictMessage,
    devicePreviewWidths: DEVICE_PREVIEW_WIDTHS, isProtectedEmbedElement, pagePreviewYoutubeIds,
    previewIframeSandbox: PAGE_PREVIEW_IFRAME_SANDBOX, videoLink: ({ id }) => `https://www.youtube.com/watch?v=${id}`,
    isDevMode: false,
  };
  return { kit, deps };
}

test("edits a single-line title and slug while the live link keeps the saved public path", () => {
  const bindings = chromeBindings({});
  const onBackLinkClick = vi.fn(async (event: { preventDefault: () => void }) => event.preventDefault());
  function Header() {
    const [title, setTitle] = useState("Saved title");
    const [slug, setSlug] = useState("saved-page");
    return <PageEditorHeader {...bindings} title={title} setTitle={setTitle} slug={slug} setSlug={setSlug}
      livePath="/saved-page" onBackLinkClick={onBackLinkClick} t={key => key} />;
  }
  const view = render(<Header />);
  const title = view.getByRole("textbox", { name: "Page title" });
  expect(fireEvent.keyDown(title, { key: "Enter", code: "Enter" })).toBe(false);
  expect(fireEvent.keyDown(title, { key: "ArrowLeft", code: "ArrowLeft" })).toBe(true);
  fireEvent.change(title, { target: { value: "Pasted\n\nheadline\r\nnext" } });
  expect(title).toHaveValue("Pasted headline next");
  fireEvent.change(view.getByRole("textbox", { name: "URL slug" }), { target: { value: "pending-page" } });
  expect(view.getByRole("textbox", { name: "URL slug" })).toHaveValue("pending-page");
  expect(view.getByRole("link", { name: "view ↗" })).toHaveAttribute("href", "https://site.example/saved-page");
  expect(view.getByRole("link", { name: "view ↗" })).toHaveAttribute("target", "_blank");
  expect(view.getByRole("link", { name: "view ↗" })).toHaveAttribute("rel", "noreferrer");
  expect(bindings.deps.siteUrl).toHaveBeenLastCalledWith({ path: "/saved-page" });
  const back = view.getByRole("link", { name: "Back: Pages" });
  expect(back).toHaveAttribute("href", "/admin/pages");
  expect(fireEvent.click(back)).toBe(false);
  expect(onBackLinkClick).toHaveBeenCalledTimes(1);
});

function actionProps(_required: Record<string, never>): Parameters<typeof PageEditorActions>[0] {
  return {
    dirty: false, message: null, error: null, status: "draft", setStatus: vi.fn(), saving: false,
    onPublish: vi.fn(), onSave: vi.fn(), onDeleteClick: vi.fn(), t: key => `translated:${key}`,
  };
}

test("draft actions dispatch only the selected control and expose translated status choices", () => {
  const props = actionProps({});
  const view = render(<PageEditorActions {...props} />);
  expect(view.getByRole("button", { name: "translated:Save" })).toHaveClass("btn-secondary");
  fireEvent.change(view.getByRole("combobox", { name: "translated:Status" }), { target: { value: "published" } });
  expect(props.setStatus).toHaveBeenCalledExactlyOnceWith("published");
  expect(view.getAllByRole("option").map(option => {
    if (!(option instanceof HTMLOptionElement)) throw new Error("Expected a native option element");
    return [option.value, option.textContent];
  })).toEqual([
    ["draft", "translated:Draft"], ["published", "translated:Published"],
  ]);
  fireEvent.click(view.getByRole("button", { name: "translated:Publish" }));
  expect(props.onPublish).toHaveBeenCalledTimes(1);
  expect(props.onSave).not.toHaveBeenCalled();
  expect(props.onDeleteClick).not.toHaveBeenCalled();
  fireEvent.click(view.getByRole("button", { name: "translated:Save" }));
  expect(props.onSave).toHaveBeenCalledTimes(1);
  fireEvent.click(view.getByRole("button", { name: "translated:Delete" }));
  expect(props.onDeleteClick).toHaveBeenCalledTimes(1);
  expect(props.onPublish).toHaveBeenCalledTimes(1);
});

test("saving blocks repeat save and publish clicks and published pages show save feedback without Publish", () => {
  const props = actionProps({});
  const view = render(<PageEditorActions {...props} dirty saving />);
  const saving = view.getByRole("button", { name: "translated:Saving…" });
  const publish = view.getByRole("button", { name: "translated:Publish" });
  expect(saving).toBeDisabled();
  expect(publish).toBeDisabled();
  fireEvent.click(saving);
  fireEvent.click(publish);
  expect(props.onSave).not.toHaveBeenCalled();
  expect(props.onPublish).not.toHaveBeenCalled();
  view.rerender(<PageEditorActions {...props} status="published" dirty message="Saved version 4" error="Body write refused" />);
  expect(view.queryByRole("button", { name: "translated:Publish" })).toBeNull();
  expect(view.getByRole("button", { name: "translated:Save •" })).toBeEnabled();
  expect(view.getByRole("button", { name: "translated:Save •" })).not.toHaveClass("btn-secondary");
  expect(view.getByText("Saved version 4")).toHaveClass("save-ok");
  expect(view.getByText("Body write refused")).toHaveClass("save-error");
});

test("a theme without page templates disables template inspection while reload stays preview-only", () => {
  const bindings = chromeBindings({});
  const props = { ...bindings, availableTemplates: [], templateChoice: null, setTemplateChoice: vi.fn(), onViewTemplateClick: vi.fn(), t: (key: string) => key };
  const view = render(<PageEditorToolbarEnd {...props} bodyFormat="html" view="preview" />);
  expect(view.getByRole("button", { name: "Reload preview" })).toBeVisible();
  expect(view.getByRole("combobox", { name: "Template" })).toBeDisabled();
  expect(view.getByRole("option")).toHaveTextContent("No templates for this theme");
  expect(view.getByRole("button", { name: "Inspect template" })).toBeDisabled();
  fireEvent.click(view.getByRole("button", { name: "Inspect template" }));
  expect(props.onViewTemplateClick).not.toHaveBeenCalled();
  expect(props.setTemplateChoice).not.toHaveBeenCalled();
  view.rerender(<PageEditorToolbarEnd {...props} bodyFormat="html" view="interactive" />);
  expect(view.queryByRole("button", { name: "Reload preview" })).toBeNull();
  expect(view.getByRole("combobox", { name: "Template" })).toBeDisabled();
});

test.each(["doc", undefined] as const)("does not offer a template picker for the %s body format", bodyFormat => {
  const bindings = chromeBindings({});
  const setTemplateChoice = vi.fn();
  const view = render(<PageEditorToolbarEnd {...bindings} bodyFormat={bodyFormat} view="preview"
    availableTemplates={["pages-default.html"]} templateChoice="pages-default.html"
    setTemplateChoice={setTemplateChoice} onViewTemplateClick={vi.fn()} t={key => key} />);
  expect(view.queryByRole("combobox", { name: "Template" })).toBeNull();
  expect(view.queryByRole("button", { name: "Inspect template" })).toBeNull();
  expect(view.getByRole("button", { name: "Reload preview" })).toBeVisible();
  expect(setTemplateChoice).not.toHaveBeenCalled();
});
