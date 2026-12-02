import { bindPageEditor, type PageEditorProps } from "./PageEditor.js";
import { ConfirmDialog } from "../react/components/ConfirmDialog/ConfirmDialog.js";
import { DevicePreviewFrame } from "../shell/components/DevicePreview/DevicePreviewFrame.js";
import { DevicePreviewToggle } from "../shell/components/DevicePreview/DevicePreviewToggle.js";
import { DEVICE_PREVIEW_WIDTHS } from "../shell/components/DevicePreview/DevicePreview.hooks.js";
import { ViewTemplateButton } from "../shell/components/TemplateSource/ViewTemplateButton.js";
import { TermPicker } from "../screens/taxonomy/TermPicker.js";
import { useTermListReveal } from "../screens/taxonomy/hooks/use-term-list-reveal.hooks.js";
import {
  pickerValueToChoice, THEME_DEFAULT_SENTINEL, pageAutosaveStaleBasisMessage,
  pageVersionConflictMessage, PAGE_PREVIEW_IFRAME_SANDBOX,
} from "./page-editor-rules.js";
import { isProtectedEmbedElement } from "./lib/embed-placeholder.js";
import { pagePreviewYoutubeIds } from "./lib/page-preview-youtube.js";

const kitDefaults = { ConfirmDialog, DevicePreviewFrame, DevicePreviewToggle, ViewTemplateButton, TermPicker };
const ruleDefaults = {
  pickerValueToChoice, THEME_DEFAULT_SENTINEL, pageAutosaveStaleBasisMessage,
  pageVersionConflictMessage, devicePreviewWidths: DEVICE_PREVIEW_WIDTHS,
  isProtectedEmbedElement, pagePreviewYoutubeIds, previewIframeSandbox: PAGE_PREVIEW_IFRAME_SANDBOX,
};

export interface PageEditorHostBinding {
  hooks: Omit<PageEditorProps["hooks"], "useTermListReveal">;
  kit: Omit<PageEditorProps["kit"], keyof typeof kitDefaults>;
  deps: Omit<PageEditorProps["deps"], keyof typeof ruleDefaults>;
}

/** Assemble package-owned chrome and rules once. UI/CMS implementations and every host hook,
 * URL, theme component and browser flag stay injected, so this preset adds no package coupling. */
export function bindPageEditorHost({ hooks, kit, deps }: PageEditorHostBinding, _optional = {}) {
  return bindPageEditor({
    hooks: { useTermListReveal, ...hooks },
    kit: { ...kitDefaults, ...kit },
    deps: { ...ruleDefaults, ...deps },
  });
}
