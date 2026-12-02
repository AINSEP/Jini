import { bindPageEditorHooks, type PageEditorDependencies } from "./use-page-editor.hooks.js";
import { prettifyHtml } from "../lib/prettify-html.js";
import {
  pageDirtyGuardBaseline, pageRefreshMayHaveUnsavedEdits, pageEditableHtml, pageAcceptsHtmlBody,
  pagePreviewFormTarget, buildPageAutosaveDraft, buildPageSavePlan, pagePartialSaveMessage,
  pageSaveSuccessMessage, pageUnchangedSaveMessage,
} from "../page-editor-rules.js";
import { createEmbedPlaceholderDescriber } from "../lib/embed-placeholder.js";
import type { navigate } from "../../shell/lib/router.js";

const ruleDefaults = {
  prettifyHtml, pageDirtyGuardBaseline,
  pageRefreshMayHaveUnsavedEdits, pageEditableHtml, pageAcceptsHtmlBody,
  createEmbedPlaceholderDescriber, pagePreviewFormTarget,
  buildPageAutosaveDraft, buildPageSavePlan, pagePartialSaveMessage,
  pageSaveSuccessMessage, pageUnchangedSaveMessage,
};

export interface PageEditorHostHooksBinding {
  hooks: PageEditorDependencies["hooks"];
  deps: Omit<PageEditorDependencies, "locale" | "hooks" | "navigate" | keyof typeof ruleDefaults>;
  navigate: typeof navigate;
}

/** Bind page-owned rules; shell hooks and browser rules stay explicit with host APIs, locale,
 * theme styling, UI/CMS behavior and timers to preserve pages isolation. Preserve the router's
 * absent-options call shape. */
export function bindPageEditorHostHooks({ hooks, deps, navigate }: PageEditorHostHooksBinding, _optional = {}) {
  return bindPageEditorHooks({
    hooks,
    deps: {
      ...ruleDefaults, ...deps,
      navigate: (routePath, options) => options === undefined ? navigate({ routePath }) : navigate({ routePath }, options),
    },
  });
}
