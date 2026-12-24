import type { ComponentType } from "react";
import type { AdminPluginDto } from "@jini-ai/core/contracts/site/cms-plugins";
import type { PluginRules } from "./rules.js";
import type { PluginsController } from "./hooks/use-plugins.hooks.js";
import type { PluginsProps, PluginsTabId } from "./Plugins.js";
/** Both tabs share row identity, disclosure, inspection and settings; their actions stay separate. */
export function PluginRows({ hooks, deps, kit, plugins, controller, rowHandleById, focusPluginId, tab }: PluginsTabPanelProps & { tab: "installed" | "downloaded" }) {
  const { useAdminLocale } = hooks;
  const { PluginRow } = kit;
  const { t, locale, onToggleEnabled, onRequestRemove } = controller;
  return (
    <ul className="plugin-rows">
      {plugins.map((plugin) => {
        const handle = rowHandleById.get(plugin.id);
        if (handle === undefined) throw new Error(`plugin ${plugin.id} has no row handle`);
        const busy = controller.rowSavingIds?.has(plugin.id) ?? controller.rowSavingId === plugin.id;
        const rowSavingId = busy ? plugin.id : null;
        const action = tab === "installed"
          ? InstalledPluginAction({ plugin, locale, rowSavingId, onToggleEnabled, deps })
          : DownloadedPluginAction({ plugin, t, locale, rowSavingId, onToggleEnabled, onRequestRemove, removeBlocker: deps.pluginRemoveBlocker(plugin), deps, kit });
        return (
          <PluginRow
            key={plugin.id}
            useAdminLocaleHook={useAdminLocale}
            plugin={plugin}
            t={t}
            expanded={controller.expandedIds.has(plugin.id)}
            onToggleExpanded={() => controller.onToggleExpanded({ id: plugin.id })}
            agentHandleBase={handle}
            onInspect={() => controller.onInspectPlugin(plugin.id)}
            {...(plugin.providerSettings ? { onSettings: () => controller.onOpenSettings(plugin.id) } : {})}
            {...(tab === "installed" ? { focused: plugin.id === focusPluginId } : {})}
            action={action}
          />
        );
      })}
    </ul>
  );
}

/** Every tab panel's inputs — one shape, so {@link PLUGINS_TAB_PANELS} can pick a panel by tab id. */
interface PluginsTabPanelProps extends Pick<PluginsProps, "hooks" | "deps" | "kit"> {
  plugins: AdminPluginDto[];
  controller: PluginsController;
  rowHandleById: Map<string, string>;
  focusPluginId?: string | null | undefined;
}

/** The Downloaded tab's two Remove notes, by {@link pluginRemoveBlocker} reason — a disabled Remove
 *  points at the one that explains it. */
const PLUGINS_REMOVE_NOTE_IDS = {
  "built-in": "plugins-remove-unavailable-note",
  enabled: "plugins-remove-enabled-note",
} as const;

/** The common empty card keeps each tab's own explanatory copy. */
function EmptyPluginList({ controller, description }: { controller: PluginsController; description: string }) {
  const { t } = controller;
  return <div className="card"><div className="empty-state">
    <p>{t("No plugins installed.")}</p>
    <p className="page-description">{t(description)}</p>
  </div></div>;
}

/** Installed includes every package and is the only tab that honors deep-link focus. */
function InstalledPanel(props: PluginsTabPanelProps) {
  if (props.plugins.length === 0) return <EmptyPluginList controller={props.controller} description="Enabled plugins extend what this site can do." />;
  return <PluginRows {...props} tab="installed" />;
}

/** The remove blockers remain visible beside the Downloaded list and describe its disabled controls. */
function DownloadedPanel(props: PluginsTabPanelProps) {
  const { controller, deps } = props;
  const { t } = controller;
  if (props.plugins.length === 0) return <EmptyPluginList controller={controller} description="A new one appears here on the next load, once it's unpacked into the site's plugin install directory." />;
  return <>
    <div className="plugins-remove-notes">
      <p id={PLUGINS_REMOVE_NOTE_IDS["built-in"]} className="page-description">{t(deps.builtInNote)}</p>
      <p id={PLUGINS_REMOVE_NOTE_IDS.enabled} className="page-description">{t("Turn a plugin off on Installed before removing it.")}</p>
    </div>
    <PluginRows {...props} tab="downloaded" />
  </>;
}

/** Marketplace: a designed empty state — see this file's header for why nothing is listed. Same
 *  capped, centered card as Agent Plugins' Marketplace (owner, 2026-10-17: it ran the full column),
 *  so it reuses that screen's `agent-plugins-marketplace-*` classes rather than a second copy. */
function MarketplacePanel({ deps, kit, controller }: PluginsTabPanelProps) {

  const { t } = controller;
  const { MarketplaceTabIcon } = kit;
  return (
    <div className="agent-plugins-marketplace-empty" role="note">
      <span className="agent-plugins-marketplace-glyph">
        <MarketplaceTabIcon size={28} />
      </span>
      <h3>{t("Nothing to browse yet")}</h3>
      <p>{t(deps.marketplaceNote)}</p>
      {controller.canInstallFolder ? null : (
        <p>{t("Install a plugin by placing its files in this site's plugin install directory.")}</p>
      )}
    </div>
  );
}

/** Add a plugin: the shared install card. Without an install controller (a test hook that omits
 *  it) the tab is empty; on a server that refuses local installs the tab is disabled and never
 *  resolves here. */
function AddPanel({ deps, kit, controller }: PluginsTabPanelProps) {

  const { productName } = deps;
  const { AddPluginPanel } = kit;
  return controller.install ? <AddPluginPanel controller={controller.install} productName={productName} /> : null;
}

export const PLUGINS_TAB_PANELS: Record<PluginsTabId, ComponentType<PluginsTabPanelProps>> = {
  installed: InstalledPanel,
  downloaded: DownloadedPanel,
  add: AddPanel,
  marketplace: MarketplacePanel,
};

function DownloadedPluginAction({ plugin, t, locale, onToggleEnabled, onRequestRemove, removeBlocker, rowSavingId, deps, kit }: Pick<PluginsTabPanelProps, "deps" | "kit"> & Pick<PluginsController, "onRequestRemove"> & {
  t: PluginsController["t"]; locale: string; onToggleEnabled: PluginsController["onToggleEnabled"];
  plugin: AdminPluginDto; removeBlocker: ReturnType<PluginRules["pluginRemoveBlocker"]>; rowSavingId: PluginsController["rowSavingId"];
}, _optional = {}) {
  const { pluginRemoveAriaLabel, pluginToggleAriaLabel, pluginToggleControl } = deps;
  const { PluginTrashIcon } = kit;
  // Downloaded must honor the same activation admission as Installed; invalid packages stay inspectable and removable.
  const control = pluginToggleControl({ plugin, rowSavingId, locale });
  const busy = rowSavingId === plugin.id;
  return (
          <>
            {plugin.enabled || !control.visible ? null : (
              <button type="button" disabled={busy || control.disabled} onClick={() => onToggleEnabled(plugin)} aria-label={pluginToggleAriaLabel({ plugin, locale })}>
                {t("Enable")}
              </button>
            )}
            <button
              type="button"
              className="jini-plugin-icon-btn"
              disabled={removeBlocker !== null || busy}
              onClick={() => onRequestRemove(plugin)}
              aria-label={pluginRemoveAriaLabel({ plugin, locale })}
              aria-describedby={removeBlocker ? PLUGINS_REMOVE_NOTE_IDS[removeBlocker] : undefined}
            >
              <PluginTrashIcon />
            </button>
          </>
        );
}

function InstalledPluginAction({ plugin, locale, rowSavingId, onToggleEnabled, deps }: Pick<PluginsTabPanelProps, "deps"> & Pick<PluginsController, "locale" | "rowSavingId" | "onToggleEnabled"> & { plugin: AdminPluginDto }, _optional = {}) {
  const control = deps.pluginToggleControl({ plugin, rowSavingId, locale });
  // Invalid, switched-off packages remain inspectable without an enable-capable control.
  return control.visible ? (
    <button type="button" disabled={control.disabled} onClick={() => onToggleEnabled(plugin)} aria-label={deps.pluginToggleAriaLabel({ plugin, locale })}>
      {control.label}
    </button>
  ) : <span className="field-hint" aria-hidden="true">—</span>;
}
