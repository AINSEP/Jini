import { useRef, useState } from "react";
import { errorMessageOf } from "@jini-ai/core/primitives";
import type { Translate } from "@jini-ai/core/text";
import type { AgentPluginListRow } from "../../agent-plugins/models.js";
import { Dialog } from "../../react/kit.js";
import type { AgentPluginsController, AgentPluginsProps } from "./AgentPlugins.js";
import { t as pluginMemoryText } from "./plugins-memory-i18n.js";

type Port = NonNullable<AgentPluginsProps["agentPluginsPort"]>;
type Rows = AgentPluginsController["agentPlugins"];
type Confirmation = { port: Port; plugin: AgentPluginListRow };

interface AgentPluginUninstallState {
  readonly controller: AgentPluginsController;
  readonly request: ((plugin: AgentPluginListRow) => void) | undefined;
  readonly pending: AgentPluginListRow | null;
  readonly busyId: string | null;
  readonly error: string | null;
  readonly confirm: (deleteMemory: boolean) => Promise<void>;
  readonly cancel: () => void;
}

export function useAgentPluginUninstall({ port, controller }: { port: Port | undefined; controller: AgentPluginsController }): AgentPluginUninstallState {
  const [opened, setOpened] = useState<Confirmation | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloaded, setReloaded] = useState<{ port: Port; before: Rows; rows: AgentPluginListRow[] }>();
  const [removed, setRemoved] = useState<{ port: Port; ids: ReadonlySet<string> }>();
  const active = useRef(false);
  const { locale, agentPlugins } = controller;
  const removedIds = port && removed?.port === port ? removed.ids : undefined;
  // The host remains the owner of later toggle and install updates.
  const rows = uninstallRows({ reloaded, port, agentPlugins, removedIds });
  // A confirmation answers for the host and row it was opened on; another host may list the same id.
  const pending = removableConfirmation({ opened, port, rows });
  if (opened && !pending) setOpened(null);

  const request = (plugin: AgentPluginListRow) => {
    if (active.current || !port || plugin.origin !== "operator-installed") return;
    setError(null);
    setOpened({ port, plugin });
  };

  const confirm = async (deleteMemory: boolean) => {
    if (!pending || !port?.uninstallAgentPlugin || active.current) return;
    const pluginId = pending.pluginId;
    active.current = true;
    setBusyId(pluginId);
    setOpened(null);
    let problem: string | null = null;
    try {
      try {
        await port.uninstallAgentPlugin({ pluginId, input: { deleteMemory } });
        setRemoved({ port, ids: new Set([...(removedIds ?? []), pluginId]) });
      } catch (failure) {
        problem = uninstallFailureMessage(failure, locale);
      }
      const { agentPlugins: rows } = await port.listAgentPlugins();
      setReloaded({ port, before: agentPlugins, rows });
    } catch {
      problem ??= pluginMemoryText({ locale, key: "Could not reload Agent Plugins." });
    } finally {
      setError(problem);
      setBusyId(null);
      active.current = false;
    }
  };

  const onInstalled = (plugin: AgentPluginListRow) => {
    setReloaded(undefined);
    setRemoved(previous => {
      if (!previous?.ids.has(plugin.pluginId)) return previous;
      const ids = new Set(previous.ids);
      ids.delete(plugin.pluginId);
      return { ...previous, ids };
    });
    controller.onInstalled(plugin);
  };
  return {
    controller: { ...controller, onInstalled, agentPlugins: rows },
    request: port?.uninstallAgentPlugin ? request : undefined,
    pending, busyId, error, confirm, cancel: () => setOpened(null),
  };
}

/** The plugin an open confirmation still applies to, or null once its host or row is gone. */
function removableConfirmation({ opened, port, rows }: { opened: Confirmation | null; port: Port | undefined; rows: Rows }): AgentPluginListRow | null {
  if (!opened || opened.port !== port || !port.uninstallAgentPlugin) return null;
  const listed = rows?.some(row => row.pluginId === opened.plugin.pluginId && row.origin === "operator-installed");
  return listed ? opened.plugin : null;
}

function uninstallRows({ reloaded, port, agentPlugins, removedIds }: {
  reloaded: { port: Port; before: Rows; rows: AgentPluginListRow[] } | undefined;
  port: Port | undefined; agentPlugins: Rows; removedIds: ReadonlySet<string> | undefined;
}): Rows {
  const rows = reloaded && reloaded.port === port && reloaded.before === agentPlugins ? reloaded.rows : agentPlugins;
  return rows && removedIds ? rows.filter(row => !removedIds.has(row.pluginId)) : rows;
}

function uninstallFailureMessage(error: unknown, locale: string): string {
  const message = error instanceof Error || typeof error === "string" ? errorMessageOf({ error }).trim() : "";
  return message || pluginMemoryText({ locale, key: "Could not uninstall the plugin." });
}

export function AgentPluginUninstallDialog({ name, locale, t, onConfirm, onCancel }: {
  name: string; locale: string; t: Translate;
  onConfirm: (deleteMemory: boolean) => void | Promise<void>; onCancel: () => void;
}) {
  return <Dialog open title={`${t("Uninstall")} ${name}`} onClose={onCancel} closeLabel={pluginMemoryText({ locale, key: "Close" })}>
    <p>{pluginMemoryText({ locale, key: "The plugin’s files are permanently removed. Saved keys and connections are kept." })}</p>
    <div className="editor-actions confirm-dialog-actions">
      <button type="button" className="btn-secondary" autoFocus onClick={onCancel}>{t("Cancel")}</button>
      <button type="button" className="btn-danger" onClick={() => void onConfirm(false)}>
        {pluginMemoryText({ locale, key: "Uninstall · keep memory" })}
      </button>
      <button type="button" className="btn-danger" onClick={() => void onConfirm(true)}>
        {pluginMemoryText({ locale, key: "Uninstall and delete memory" })}
      </button>
    </div>
  </Dialog>;
}
