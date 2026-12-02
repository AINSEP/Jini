import { bindPageEditor, type PageEditorProps } from "./PageEditor.js";
import { ConfirmDialog } from "../react/components/ConfirmDialog/ConfirmDialog.js";
import {
  pickerValueToChoice, THEME_DEFAULT_SENTINEL, pageAutosaveStaleBasisMessage,
  pageVersionConflictMessage, PAGE_PREVIEW_IFRAME_SANDBOX,
} from "./page-editor-rules.js";
import { isProtectedEmbedElement } from "./lib/embed-placeholder.js";
import { pagePreviewYoutubeIds } from "./lib/page-preview-youtube.js";

const kitDefaults = { ConfirmDialog };
const ruleDefaults = {
  pickerValueToChoice, THEME_DEFAULT_SENTINEL, pageAutosaveStaleBasisMessage,
  pageVersionConflictMessage,
  isProtectedEmbedElement, pagePreviewYoutubeIds, previewIframeSandbox: PAGE_PREVIEW_IFRAME_SANDBOX,
};

export interface PageEditorHostBinding {
  hooks: PageEditorProps["hooks"];
  kit: Omit<PageEditorProps["kit"], keyof typeof kitDefaults>;
  deps: Omit<PageEditorProps["deps"], keyof typeof ruleDefaults>;
}

/** Assemble page-owned rules and shared dialog chrome once. Browser chrome and taxonomy
 * collaborators stay injected alongside host hooks, URLs and theme components so the pages
 * entry cannot pull browser or screens domains into its runtime closure. */
export function bindPageEditorHost({ hooks, kit, deps }: PageEditorHostBinding, _optional = {}) {
  return bindPageEditor({
    hooks,
    kit: { ...kitDefaults, ...kit },
    deps: { ...ruleDefaults, ...deps },
  });
}
