import { agentHandle } from "@jini-ai/core/agent-handles";
import type { AdminPluginDto } from "@jini-ai/core/contracts/site/cms-plugins";
import { Badge, Switch } from "../../react/kit.js";
import type { PluginsProps } from "./Plugins.js";
import type { PluginsController } from "./hooks/use-plugins.hooks.js";

export const PLUGIN_ENABLED_REMOVE_NOTE_ID = "plugins-remove-enabled-note";

/** Keep activation and removal together; hiding activation must never make an invalid package enableable. */
export function InstalledPluginAction({ plugin, controller, deps, kit, handle }: {
  plugin: AdminPluginDto; controller: PluginsController; handle: string;
} & Pick<PluginsProps, "deps" | "kit">, _optional = {}) {
  const { t, locale, rowSavingId, onToggleEnabled, onRequestRemove } = controller;
  const control = deps.pluginToggleControl({ plugin, rowSavingId, locale });
  const busy = rowSavingId === plugin.id;
  // AC-21: an invalid, switched-off row still gets no enable-capable control; its switch is disabled.
  const disabled = busy || !control.visible || control.disabled;
  const blocker = deps.pluginRemoveBlocker(plugin);
  const { PluginTrashIcon } = kit;
  return <>
    {plugin.source === "built-in" ? <Badge>{t(`Built in — ships with ${deps.productName}`)}</Badge> : null}
    <span className="jini-agent-plugin-state">{plugin.enabled ? t("Enabled") : t("Disabled")}</span>
    <Switch label={deps.pluginToggleAriaLabel({ plugin, locale })} checked={plugin.enabled} disabled={disabled}
      attrs={{ ...agentHandle({ handle: `${handle}-enabled` }, { role: "checkbox", label: `Change activation for ${plugin.name}` }), "aria-busy": busy }}
      onCheckedChange={() => { if (!disabled) void onToggleEnabled(plugin); }} />
    {/* Shipped packages have no removable artifact. Keep their switch without a dead uninstall action. */}
    {plugin.source === "site" ? <button type="button" className="jini-plugin-icon-btn"
      disabled={busy || blocker !== null} onClick={() => onRequestRemove(plugin)}
      aria-label={deps.pluginRemoveAriaLabel({ plugin, locale })}
      aria-describedby={blocker === "enabled" ? PLUGIN_ENABLED_REMOVE_NOTE_ID : undefined}
      {...agentHandle({ handle: `${handle}-remove` }, { role: "button", label: `Review removing ${plugin.name}` })}>
      <PluginTrashIcon />
    </button> : null}
  </>;
}
