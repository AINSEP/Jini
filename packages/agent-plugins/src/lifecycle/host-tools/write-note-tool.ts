import { hostToolDiscovery } from './discovery-metadata.js';
import { defineTool, arg, type ToolMetadataById } from "@jini-ai/core";
import { DEFAULT_PLUGIN_MEMORY_LIMITS } from "../../../core/persistent-state.js";
import { requireInputRecord, requireString, type AgentToolDefinition, type AgentToolSideEffect, type ToolHandler } from "@jini-ai/core";
import type { AgentPluginHostToolPorts, RequireHostToolPermission } from "./ports.js";

export const WRITE_PLUGIN_NOTE = "agent_plugin_write_note";
/** The note tool's catalog entry; the host names the permission a note write needs.
 * @complexity O(1). */
export function pluginNoteToolCatalog(required: { readonly permission: string }, optional: { readonly metadata?: ToolMetadataById } = {}): AgentToolDefinition[] {
  return [defineTool({ name: WRITE_PLUGIN_NOTE,
  purpose: "Save a project note the user asked an installed plugin to remember.",
    description: [
      "Save a project note the user asked an installed plugin to remember.",
      "Use when: The user explicitly asks to save a project note.",
      "Don't use when: The plugin discovered a fact about an account. Use that plugin’s learned memory tool.",
      "Arguments: Use the installed plugin ID and a relative path for the note.",
      "Returns: A saved flag and the saved note details.",
      "Side effects: Writes the note directly to the workspace.",
      "Fails when: The plugin is missing, permission is denied, or the note path or content is invalid.",
    ].join("\n"),
    metadata: hostToolDiscovery(WRITE_PLUGIN_NOTE, { title: "Save a project note", search: { keywords: "save note remember project preference guidance instruction plugin workspace", queries: ["Remember that this project uses metric units.", "Save my packaging preference as a project note.", "Add this instruction to the installed plugin’s project notes."] } }, optional.metadata),
  sideEffects: "mutates-durable-state", authorization: { permission: required.permission },
  inputExample: { pluginId: "example-plugin", entryPath: "notes/project.md", text: "Prefer metric units." },
  usageNotes: "Use the user's requested note, its package-relative path, and the ID of the installed Agent Plugin.",
  inputSchema: { type: "object", additionalProperties: false, required: ["pluginId", "entryPath", "text"],
    properties: { pluginId: arg.string({ description: "ID of the installed plugin." }), entryPath: arg.string({ description: "Relative path where the project note is saved." }), text: arg.string({ description: "The project note in the user’s words." }, { maxLength: 16384 }) } },
  })];
}
export const pluginNoteRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map<string, AgentToolSideEffect>([[WRITE_PLUGIN_NOTE, "mutates-durable-state"]]);
/**
 * The note-saving handler. Notes are context, never a permission grant.
 * @param required.workspaceId The workspace whose plugin state receives the note.
 * @param required.requirePermission Throws unless the principal holds `ports.permissions.enable`.
 * @param required.ports Installed-plugin lifecycle, layout and memory store.
 * @complexity O(p) for p installed plugins.
 */
export function pluginNoteHandler(
  required: { workspaceId: string; requirePermission: RequireHostToolPermission; ports: Pick<AgentPluginHostToolPorts, "lifecycle" | "layout" | "memory" | "permissions"> },
  _optional: Record<string, never> = {},
): ToolHandler {
  const { lifecycle } = required.ports;
  return async (ctx) => {
    ctx = { ...ctx, input: structuredClone(ctx.input), principal: { ...ctx.principal }, run: { ...ctx.run } };
    const input = requireInputRecord({ input: ctx.input });
    if (Object.keys(input).some(key => !["pluginId", "entryPath", "text"].includes(key))) throw new Error("Unexpected note field");
    const pluginId = requireString({ input, key: "pluginId" });
    const entryPath = requireString({ input, key: "entryPath" });
    const text = requireString({ input, key: "text" });
    lifecycle.normalizePackageEntryPath({ rawEntryPath: entryPath });
    if (Buffer.byteLength(text, "utf8") > DEFAULT_PLUGIN_MEMORY_LIMITS.notes || text.includes("\0")) throw new Error("Note is not valid bounded UTF-8 text");
    const workspaceId = required.workspaceId;
    await required.requirePermission({ workspaceId,
      principalId: ctx.principal.id, permission: required.ports.permissions.enable }, { entityType: "agent-plugin", entityId: pluginId });
    const layout = required.ports.layout;
    const installed = async () => (await lifecycle.listInstalledPlugins({ workspaceRoot: layout.forWorkspace({ workspaceId }).root })).some(plugin => plugin.pluginId === pluginId);
    if (!(await installed())) throw new Error("Agent Plugin is not installed");
    if (ctx.signal.aborted) return { saved: false, reason: "abandoned" };
    return { saved: true, ...await required.ports.memory.pluginMemory({ workspaceId, pluginId }).writeNote({ entryPath, text }) };
  };
}
