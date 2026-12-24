import { ConfirmActionDialog } from "../../shell/components/ConfirmActionDialog.js";

import { useAgentPluginDisableConfirm } from "./hooks/use-agent-plugin-disable-confirm.hooks.js";
import type { PluginRules } from "./rules.js";

import { type Translate } from '@jini-ai/core/text';
/**
 * Confirm turning off a plugin before the assistant loses its skills on the next run.
 * The older remove variant still controls activation for hosts that use it. Permanent
 * uninstall has its own confirmation and calls a separate host port.
 */

interface AgentPluginDisableConfirmDialogProps {
  /** The plugin's own human-readable display name (`agentPluginDisplayName(plugin)`) —
   *  must name the exact plugin being disabled, not a generic "this plugin". */
  name: string;
  /** Which control opened this dialog — see this file's own header for what each reads and why. */
  variant: "disable" | "remove";
  /** The row's recorded provenance; picks the body's last sentence (`buildAgentPluginDisableConfirmCopy`). */
  origin?: "bundled" | "operator-installed" | undefined;
  /** Enabled plugins that need a capability this one provides, as the server listed them. */
  requiredBy?: readonly string[] | undefined;
  /** This plugin row's own agent-handle base (e.g. `agent-plugin-row-site-compliance`) — Confirm/
   *  Cancel publish as `<rowHandle>-<variant>-confirm` / `<rowHandle>-<variant>-cancel`, nesting
   *  under the row's own control (`<rowHandle>-enabled` or `<rowHandle>-remove`) the same way
   *  `ExternalMcpRemoveConfirmDialog` nests its own controls under its card's handle. */
  agentHandleBase: string;
  onConfirm: () => void;
  onCancel: () => void;
  /** The screen's own bound translator, threaded down rather than called again here — same
   *  convention `ExternalMcpRemoveConfirmDialog` uses for its own `t`. */
  t: Translate;
  /** The host's bound rule functions (it owns the product name and the translator). */
  rules: Pick<PluginRules, "buildAgentPluginDisableConfirmCopy">;
  /** Dependency injection seam for tests — see `PostsProps.usePostsHook` for the convention. */
  useAgentPluginDisableConfirmHook?: typeof useAgentPluginDisableConfirm;
}

export function AgentPluginDisableConfirmDialog({
  name,
  variant,
  origin,
  requiredBy,
  agentHandleBase,
  onConfirm,
  onCancel,
  t,
  rules,
  useAgentPluginDisableConfirmHook = useAgentPluginDisableConfirm,
}: AgentPluginDisableConfirmDialogProps) {
  const { copy, dialogRef } = useAgentPluginDisableConfirmHook({ name, variant, origin, requiredBy, onCancel, t, rules });
  const titleId = `${agentHandleBase}-${variant}-confirm-title`;
  const confirmWord = variant === "remove" ? "Turn off" : "Disable";

  return (
    /* Cancel is the default-focused control, matching `ExternalMcpRemoveConfirmDialog`'s own
       "the interrupting action is never the default" precedent. */
    <ConfirmActionDialog
      dialogRef={dialogRef}
      titleId={titleId}
      title={copy.title}
      body={copy.body}
      onCancel={onCancel}
      onConfirm={onConfirm}
      extra={copy.dependents ?? null}
      cancelText={t("Cancel")}
      confirmText={t(confirmWord)}
      cancelHandle={`${agentHandleBase}-${variant}-cancel`}
      cancelAgentLabel={`Close this dialog without ${variant === "remove" ? "turning off" : "disabling"} ${name}`}
      confirmHandle={`${agentHandleBase}-${variant}-confirm`}
      confirmAgentLabel={variant === "remove" ? `Turn off ${name}` : `Disable ${name} for this site`}
    />
  );
}
