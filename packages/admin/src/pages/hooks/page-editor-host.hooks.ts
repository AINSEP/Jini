import { bindPageEditorHooks, type PageEditorDependencies } from "./use-page-editor.hooks.js";
import { useDevicePreviewDevice, usePreviewPaneWidth } from "../../shell/components/DevicePreview/DevicePreview.hooks.js";
import { useContentRefreshSubscription } from "../../shell/hooks/use-content-refresh-subscription.hooks.js";
import { useAgentScreenEntry } from "../../shell/hooks/use-agent-screen-context.hooks.js";
import { useExternalEntryRefresh } from "../../shell/hooks/use-external-entry-refresh.hooks.js";
import { isUnexpectedServerFailure } from "../../shell/lib/server-failure.js";
import { prettifyHtml } from "../lib/prettify-html.js";
import { unchangedSaveHandlers } from "../../shell/lib/unchanged-save-warning.js";
import {
  pageDirtyGuardBaseline, pageRefreshMayHaveUnsavedEdits, pageEditableHtml, pageAcceptsHtmlBody,
  pagePreviewFormTarget, buildPageAutosaveDraft, buildPageSavePlan, pagePartialSaveMessage,
  pageSaveSuccessMessage, pageUnchangedSaveMessage,
} from "../page-editor-rules.js";
import { createEmbedPlaceholderDescriber } from "../lib/embed-placeholder.js";
import { slugRedirectPath } from "../../shell/lib/slug-redirect-path.js";
import { editorTemplateOptions } from "../../shell/lib/editor-template-options.rules.js";
import type { navigate } from "../../shell/lib/router.js";

const hookDefaults = {
  useDevicePreviewDevice, usePreviewPaneWidth, useAgentScreenEntry,
  useExternalEntryRefresh, useContentRefreshSubscription,
};
const ruleDefaults = {
  isUnexpectedServerFailure, prettifyHtml, unchangedSaveHandlers, pageDirtyGuardBaseline,
  pageRefreshMayHaveUnsavedEdits, pageEditableHtml, pageAcceptsHtmlBody,
  createEmbedPlaceholderDescriber, slugRedirectPath, editorTemplateOptions, pagePreviewFormTarget,
  buildPageAutosaveDraft, buildPageSavePlan, pagePartialSaveMessage,
  pageSaveSuccessMessage, pageUnchangedSaveMessage,
};

export interface PageEditorHostHooksBinding {
  hooks: Omit<PageEditorDependencies["hooks"], keyof typeof hookDefaults>;
  deps: Omit<PageEditorDependencies, "locale" | "hooks" | "navigate" | keyof typeof ruleDefaults>;
  navigate: typeof navigate;
}

/** Bind the package's rules and shell hooks; host APIs, locale, theme styling, UI/CMS behavior,
 * timers and browser ports remain explicit. Preserve the router's absent-options call shape. */
export function bindPageEditorHostHooks({ hooks, deps, navigate }: PageEditorHostHooksBinding, _optional = {}) {
  return bindPageEditorHooks({
    hooks: { ...hookDefaults, ...hooks },
    deps: {
      ...ruleDefaults, ...deps,
      navigate: (routePath, options) => options === undefined ? navigate({ routePath }) : navigate({ routePath }, options),
    },
  });
}
