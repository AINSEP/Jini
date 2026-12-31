import { hostToolDiscovery } from './discovery-metadata.js';
import { defineTool, arg, type ToolMetadataById } from "@jini-ai/core";
import { DEFAULT_PLUGIN_MEMORY_LIMITS } from "../../../core/persistent-state.js";
import { requireInputRecord, requireString, ToolInputError, type AgentToolDefinition, type AgentToolSideEffect, type ToolHandler } from "@jini-ai/core";
import type { AgentPluginHostToolPorts, RequireHostToolPermission } from "./ports.js";

export const WRITE_PLUGIN_NOTE = "agent_plugin_write_note";
/** The note tool's catalog entry; the host names the permission a note write needs.
 * @complexity O(1). */
export function pluginNoteToolCatalog(required: { readonly permission: string }, optional: { readonly metadata?: ToolMetadataById } = {}): AgentToolDefinition[] {
  return [defineTool({ name: WRITE_PLUGIN_NOTE,
  purpose: "Save a project note the user asked an installed Agent Plugin to remember.",
    description: `Saves a user-requested project note directly into an installed Agent Plugin's workspace note store.
Use when: The user explicitly asks to save or remember a project note, preference, or instruction for an installed Agent Plugin.
Don't use when: Saving or reading facts the plugin learned about an account — use that plugin's <plugin_tool_id>__memory_write or <plugin_tool_id>__memory_read tool instead; finding installed Agent Plugin IDs — use search_agent_plugin_local instead.
Arguments: pluginId (required non-empty installed Agent Plugin ID from search_agent_plugin_local), entryPath (required package-relative path such as "notes/project.md"), and text (required non-empty UTF-8 text, at most 16384 bytes, no NUL characters). Extra fields are rejected.
Returns: { saved: true, ... } with the saved note details from the plugin memory store, or { saved: false, reason: "abandoned" } if the run signal was aborted before writing.
Side effects: Writes or overwrites the note directly in the workspace's plugin memory store; notes provide context only and never grant permissions.
Fails when: Input is not an object or pluginId/entryPath/text is missing (ToolInputError), extra fields are passed (Error: "Unexpected note field"), entryPath is not a valid relative path, text exceeds 16384 UTF-8 bytes or contains a NUL byte (ToolInputError: "Note is not valid bounded UTF-8 text"), caller lacks the host plugin enable permission, or pluginId is not installed (Error: "Agent Plugin is not installed").`,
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
    // The schema counts characters, so multibyte text still needs a byte check here.
    if (Buffer.byteLength(text, "utf8") > DEFAULT_PLUGIN_MEMORY_LIMITS.notes || text.includes("\0")) {
      throw new ToolInputError({ message: "Note is not valid bounded UTF-8 text" });
    }
    const workspaceId = required.workspaceId;
    await required.requirePermission({ workspaceId,
      principalId: ctx.principal.id, permission: required.ports.permissions.enable }, { entityType: "agent-plugin", entityId: pluginId });
    const layout = required.ports.layout;
    const installed = async () => (await lifecycle.listInstalledPlugins({ workspaceRoot: layout.forWorkspace({ workspaceId }).root }, { pluginId })).some(plugin => plugin.pluginId === pluginId);
    if (!(await installed())) throw new Error("Agent Plugin is not installed");
    if (ctx.signal.aborted) return { saved: false, reason: "abandoned" };
    return { saved: true, ...await required.ports.memory.pluginMemory({ workspaceId, pluginId }).writeNote({ entryPath, text }) };
  };
}
