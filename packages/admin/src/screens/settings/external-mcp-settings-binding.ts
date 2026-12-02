import { useT } from "../../react/kit.js";
import type { ConfirmActionDialog } from "../../shell/components/ConfirmActionDialog.js";
import { ExternalMcpSharedChoice } from "./ExternalMcpSharedChoice.js";
import { ExternalMcpRemoveConfirmDialog } from "./ExternalMcpRemoveConfirmDialog.js";
import { ExternalMcpToolsModal } from "./ExternalMcpToolsModal.js";
import { useExternalMcpToolsModalEscape } from "./ExternalMcpToolsModal.hooks.js";
import { useExternalMcpRemoveConfirm } from "./hooks/use-external-mcp-remove-confirm.hooks.js";
import { grantWriteFieldValue, describeDriftHeadline, parseSavedToolNames } from "./external-mcp-tool-drift.js";
import { EXTERNAL_MCP_DRIFT_COPY } from "./external-mcp-drift-copy.js";
import { buildExternalMcpRemoveConfirmCopy, isBuiltInExternalMcpSource, buildExternalMcpFieldSpecs,
  EXTERNAL_MCP_ADD_FORM_HANDLE, externalMcpNeedsSignIn, resolveExternalMcpEffectiveAuthMode,
  buildExternalMcpCardHandles, resolveExternalMcpEffectiveTransport } from "./rules.js";

/** Add only same-package defaults; external hooks remain required at the consuming panel's typed boundary. */
export function createExternalMcpSettingsHooks<THooks extends object>(required: THooks, _optional = {}) {
  return { ...required, useKitT: useT, useExternalMcpToolsModalEscape, useExternalMcpRemoveConfirm };
}

/** The MCP panel implementation and UI primitives are host-injected, with no cross-package runtime imports. */
export function createExternalMcpSettingsKit<TKit extends { ConfirmActionDialog: typeof ConfirmActionDialog }>(required: TKit, _optional = {}) {
  return { ...required, ExternalMcpSharedChoice, ExternalMcpToolsModal, ExternalMcpRemoveConfirmDialog };
}

/** Keep the rules and their drift dictionary paired; product vars and picker collaborators belong to the host. */
export function createExternalMcpSettingsDeps<TDeps extends object>(required: TDeps, _optional = {}) {
  return { ...required, buildExternalMcpCardHandles, buildExternalMcpFieldSpecs,
    isBuiltInExternalMcpSource, externalMcpNeedsSignIn, resolveExternalMcpEffectiveTransport,
    resolveExternalMcpEffectiveAuthMode, parseSavedToolNames, grantWriteFieldValue, describeDriftHeadline,
    buildExternalMcpRemoveConfirmCopy, driftCopy: EXTERNAL_MCP_DRIFT_COPY, EXTERNAL_MCP_ADD_FORM_HANDLE };
}
