import { hostToolDiscovery } from './discovery-metadata.js';
import { arg, defineTool, buildDomainRegistrations, indexCatalogById, requireInputRecord, requireString,
  type AgentToolDefinition, type AgentToolSideEffect, type ToolHandler, type ToolMetadataById, type ToolRegistration } from "@jini-ai/core";
import type { PluginMemory } from "../../../core/persistent-state.js";
import type { AgentPluginHostToolPorts, ApplyHostToolApprovalPolicy } from "./ports.js";
import type { AgentPluginScopeContext } from "./scope.js";

/** List this plugin's learned entries, or read one; only an absent file becomes exists:false.
 * Containment, permission and other filesystem errors still propagate from the storage owner.
 * @complexity One bounded Jini list or one file read; storage owns byte/file caps.
 */
async function readMemory({ memory, pluginId, input }: { memory: PluginMemory; pluginId: string; input: Record<string, unknown> }, _options = {}) {
  if (input.entryPath === undefined) return { pluginId, entries: await memory.list({ kind: "learned" }) };
  const entryPath = requireString({ input, key: "entryPath" });
  try {
    return { pluginId, entryPath, text: await memory.learned.read({ entryPath }) };
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return { pluginId, entryPath, exists: false };
    throw error;
  }
}

interface Identity { readonly id: string; readonly pluginId: string; readonly archiveDigest: string; }
/** Every capability closes over its owning plugin. Caller-controlled ids/kinds are rejected. */
export function buildPluginMemoryRegistrations(required: {
  withExtensionApprovalPolicy: ApplyHostToolApprovalPolicy;
  sources: readonly Identity[]; workspaceId: string; ports: Pick<AgentPluginHostToolPorts, "memory" | "permissions" | "metadata">;
  gate: { isCallable(plugin: { pluginId: string; archiveDigest: string }, context?: AgentPluginScopeContext): Promise<boolean> };
}, _optional: {} = {}): ToolRegistration[] {
  const { withExtensionApprovalPolicy } = required;
  const catalog: AgentToolDefinition[] = [];
  const handlers: Record<string, ToolHandler> = {};
  const risk = new Map<string, AgentToolSideEffect>();
  const owners = new Map<string, Identity>();
  const approvalFamilies = new Map<string, 'plugin-memory-read' | 'plugin-memory-write'>();
  for (const source of required.sources) {
    for (const operation of ["read", "write"] as const) {
      const id = `${source.id}__memory_${operation}`;
      const sideEffects = operation === "read" ? "none" : "mutates-durable-state";
      catalog.push(memoryToolDefinition({ id, source, operation, sideEffects, permission: required.ports.permissions.use, metadata: required.ports.metadata }));
      owners.set(id, source); risk.set(id, sideEffects);
      approvalFamilies.set(id, operation === "read" ? 'plugin-memory-read' : 'plugin-memory-write');
      handlers[id] = async ctx => {
        const input = requireInputRecord({ input: ctx.input });
        const allowed = operation === "read" ? ["entryPath"] : ["entryPath", "text"];
        if (Object.keys(input).some(key => !allowed.includes(key))) throw new Error("Memory tool accepts no plugin id, kind, or other fields");
        const memory = required.ports.memory.pluginMemory({ workspaceId: required.workspaceId, pluginId: source.pluginId });
        if (operation === "read") return readMemory({ memory, pluginId: source.pluginId, input });
        return memory.learned.write({ entryPath: requireString({ input, key: "entryPath" }), text: requireString({ input, key: "text" }) });
      };
    }
  }
  return buildDomainRegistrations({ ...(required.ports.metadata ? { metadata: required.ports.metadata } : {}), domain: "agent-plugin-memory", catalogModule: "lifecycle/host-tools/memory-tools.ts",
    catalog: indexCatalogById({ catalog }), handlers, derivedRisk: risk,
  }).map(registration => {
    const owner = owners.get(registration.descriptor.id)!;
    const policy = registration.policy;
    return withExtensionApprovalPolicy({ registration: { ...registration, policy: { authorize: async ctx =>
      (await required.gate.isCallable(owner, ctx)) ? policy.authorize(ctx) : "deny" } },
      family: approvalFamilies.get(registration.descriptor.id)! });
  });
}

function memoryToolDefinition(
  { id, source, operation, sideEffects, permission, metadata }: { id: string; source: Identity; operation: "read" | "write"; sideEffects: AgentToolSideEffect; permission: string; metadata: ToolMetadataById | undefined },
  _optional: Record<string, never> = {},
): AgentToolDefinition {
  const plugin = source.pluginId.split('/').at(-1)!.replaceAll('-', ' ');
  const entryPath = arg.string({ description: "Relative path of a learned account entry." });
  const schema = { type: "object", additionalProperties: false };
  // Reading can also list entries. Writing requires a path and changes stored knowledge.
  if (operation === "read") {
    const purpose = `Read account facts remembered by ${plugin}.`;
    return defineTool({
      name: id, purpose, sideEffects, authorization: { permission },
      description: [
        purpose,
        "Use when: You need previously learned account facts for this plugin or want to list its saved learned entries.",
        `Don't use when: You want to save or update learned account facts — use ${source.id}__memory_write instead; or you need the plugin's operating instructions — use load_agent_plugin instead.`,
        "Arguments: Optional entryPath (relative path of one learned account entry); omit entryPath to list all saved learned entries.",
        "Returns: { pluginId, entries } when entryPath is omitted, { pluginId, entryPath, text } when the entry exists, or { pluginId, entryPath, exists: false } when the entry is absent (ENOENT). Never credentials or permissions.",
        "Side effects: None; reads learned account knowledge without changing stored files.",
        "Fails when: The plugin is no longer callable (policy returns 'deny'), input is not an object or entryPath is empty (ToolInputError), unexpected keys are passed (Error: 'Memory tool accepts no plugin id, kind, or other fields'), or storage rejects an invalid path or filesystem error other than ENOENT.",
      ].join("\n"),
      metadata: hostToolDiscovery(id, { title: "Read learned account facts", search: {
        keywords: `${plugin} recall read learned account knowledge memory facts entries`,
        queries: [`What account facts did ${plugin} learn?`, `List the account entries saved by ${plugin}.`, `Read the saved account knowledge for ${plugin}.`],
      } }, metadata),
      inputExample: {},
      inputSchema: { ...schema, required: [], properties: { entryPath } },
    });
  }
  const purpose = `Save account facts learned by ${plugin}.`;
  return defineTool({
    name: id, purpose, sideEffects, authorization: { permission },
    description: [
      purpose,
      "Use when: The plugin discovered account facts worth reusing in future sessions.",
      `Don't use when: The user asks to save a project note — use agent_plugin_write_note instead; or you only want to read or list saved facts — use ${source.id}__memory_read instead.`,
      "Arguments: Required entryPath (relative path of the learned entry) and required text (plain-text account facts; leave out credentials and permissions).",
      "Returns: The storage write result returned by memory.learned.write for the saved entry.",
      "Side effects: Writes or overwrites the plugin's learned account entry in persistent workspace storage; does not change plugin guidance or permissions.",
      "Fails when: The plugin is no longer callable (policy returns 'deny'), input is not an object or entryPath/text is missing or empty (ToolInputError), unexpected keys are passed (Error: 'Memory tool accepts no plugin id, kind, or other fields'), or storage refuses the path or write.",
    ].join("\n"),
    metadata: hostToolDiscovery(id, { title: "Save learned account facts", search: {
      keywords: `${plugin} refresh save learned account knowledge memory facts write`,
      queries: [`Save the account facts ${plugin} just learned.`, `Refresh the learned account knowledge for ${plugin}.`, `Write this discovered account detail to ${plugin}'s memory.`],
    } }, metadata),
    inputExample: { entryPath: "account.md", text: "The account uses metric units." },
    inputSchema: { ...schema, required: ["entryPath", "text"], properties: { entryPath, text: arg.string({ description: "Learned account facts in plain text." }) } },
  });
}
