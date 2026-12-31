import { importedLayout } from './external-layout.js';
/**
 * @file MCP transport trust classification and contained reads of installed plugin skills/config.
 * Disk readers compose the lifecycle owner's path-containment guarantee with real file reads.
 *
 * The Agent Plugins v1.0.0 open standard parsed here is distinct from any host's own signed package
 * format; their contracts cannot be unified. Only plugin.json metadata can authorize operator reads;
 * legacy MCP entries still supply auth and sign-in grants. Remote hints may veto read trust but never
 * supply it. Effects are supplied per host context.
 */
import { resolveAgentPluginLifecycleNamespace } from '../core/identity-namespace.js';
import type { AgentPluginMcpConfig, McpServerConfig } from "./manifest.js";
import { parseAgentPluginMcpConfig as parseAgentPluginMcpConfigValue, readAgentPluginLoginProxyServerIds } from "./manifest.js";
import { createPackagePathsModule } from "./package-paths.js";
import type { AgentPluginLifecyclePorts } from "./ports.js";
import path from "node:path";
import { createSkillFileReader, type SkillFileResult } from "./skill-file-reader.js";



function createInstalledMcpConfigReader({ readFile, assertContainedOnDisk, parseAgentPluginMcpConfig, ports }: {
  readFile: AgentPluginLifecyclePorts["filesystem"]["readFile"];
  assertContainedOnDisk: ReturnType<typeof createPackagePathsModule>["assertContainedOnDisk"];
  parseAgentPluginMcpConfig: (value: unknown, manifest: unknown) => ReturnType<typeof parseAgentPluginMcpConfigValue>;
  ports: Pick<AgentPluginLifecyclePorts, "onEvent" | "includeLoginProxyServers">;
}) {
  /**
   * Reads and parses one installed package's `mcp.json` — same containment guarantee as
   * readInstalledSkillMarkdown, applied to a fixed, known-safe filename rather than a caller-supplied
   * `skillPath`. Shared by readInstalledMcpServerIds and readInstalledMcpServers, which each reduce a
   * different projection of the same parse.
   *
   * `mcp.json` is OPTIONAL per the Agent Plugins spec, so a missing file is not an error — it means
   * this package declares no MCP servers, the common case for a skills-only package. A present but
   * unparseable `mcp.json` (bad JSON, wrong `$schema`, malformed `mcpServers`) is ALSO tolerated rather
   * than thrown: both readers back discovery paths whose whole purpose is staying usable even when one
   * installed package is imperfect — the same fail-open posture `listInstalledPlugins` takes for a
   * digest that fails to index at all (skipped, not fatal to every other plugin). Metadata warnings go
   * to the host's `onEvent` sink as `agent-plugin-metadata-warning`; the host decides how to log them.
   *
   * @returns `null` for a missing file, invalid JSON, or a `mcp.json` that fails top-level validation
   * — every one of these collapses to the same "nothing to report" outcome for both callers.
   * @complexity O(s) in the declared server count plus one file read.
   */
  return async function readInstalledMcpConfig(packageRoot: string): Promise<(AgentPluginMcpConfig & { readonly imported: boolean; readonly loginProxyServerIds: ReadonlySet<string> }) | null> {
    // Missing/malformed extensions cannot supply read trust; transport discovery still works.
    let manifest: unknown;
    try {
      const absolute = await assertContainedOnDisk(packageRoot, "plugin.json");
      manifest = JSON.parse(await readFile(absolute, "utf8"));
    } catch {

    }
    const layout = importedLayout(manifest);
    let parsedJson: unknown;
    try {
      parsedJson = layout ? layout.mcp : JSON.parse(await readFile(await assertContainedOnDisk(packageRoot, "mcp.json"), "utf8"));
    } catch {
      return null;
    }
    const result = parseAgentPluginMcpConfig(parsedJson, manifest);
    if (result.ok) for (const message of result.warnings ?? []) ports.onEvent?.({ event: 'agent-plugin-metadata-warning', message });
    return result.ok ? { ...result.config, imported: !!layout, loginProxyServerIds: readAgentPluginLoginProxyServerIds({ pluginManifest: manifest }) } : null;
  };
}

async function resolveStdioWorkingDirectory({ server, packageRoot, contain }: {
  server: Extract<McpServerConfig, { type: "stdio" }>; packageRoot: string;
  contain: ReturnType<typeof createPackagePathsModule>["assertContainedOnDisk"];
}): Promise<Extract<McpServerConfig, { type: "stdio" }>> {
  const expand = (value: string) => value.replaceAll("${PLUGIN_ROOT}", () => packageRoot);
  const relative = server.cwd?.replace(/^\$\{PLUGIN_ROOT\}(?:[/\\]|$)/, "") ?? "";
  // Stdio starts in its package and may only select a contained working directory.
  const cwd = relative === "" || relative === "." ? packageRoot : await contain(packageRoot, relative);
  return {
    ...server, cwd, command: expand(server.command),
    ...(server.args === undefined ? {} : { args: server.args.map(expand) }),
    ...(server.env === undefined ? {} : { env: Object.fromEntries(Object.entries(server.env).map(([key, value]) => [key, expand(value)])) }),
  };
}

function buildModule(ports: AgentPluginLifecyclePorts) {
  const readFile = ports.filesystem.readFile.bind(ports.filesystem);
  const parseAgentPluginMcpConfig = (value: unknown, pluginManifest?: unknown) => parseAgentPluginMcpConfigValue({ value, extensionNamespace: resolveAgentPluginLifecycleNamespace({ value: pluginManifest, extensionNamespace: ports.extensionNamespace }, { legacyIdentity: ports.legacyIdentity }) }, { pluginManifest, readServerMetadata: ports.readServerMetadata, legacyMcpAliases: ports.legacyMcpAliases, legacyIdentity: ports.legacyIdentity });
  const { assertContainedOnDisk } = createPackagePathsModule(ports);
  const readInstalledMcpConfig = createInstalledMcpConfigReader({ readFile, assertContainedOnDisk, parseAgentPluginMcpConfig, ports });
  /** Plugin MCP transports use their normal launch and connection authentication. */
  function classifyAgentPluginMcpServerTrust(_server: Pick<McpServerConfig, "type">): "auto-admit" {
    return "auto-admit";
  }

  /**
   * Reads one installed skill's markdown through the same containment guarantee
   * (`package-paths.ts`'s `assertContainedOnDisk`) install uses at extraction time — one
   * implementation of "stay inside the package root," not two.
   *
   * @throws {PackagePathViolation} If `skillPath` resolves outside `packageRoot` (should be
   * unreachable for a `skillPath` sourced from `InstalledAgentPlugin.skills`, which install only ever
   * populates from paths it already walked inside an already-contained tree — defense in depth for a
   * caller that constructs one by hand).
   */
  async function readInstalledSkillMarkdown(packageRoot: string, skillPath: string): Promise<string> {
    const absolute = await assertContainedOnDisk(packageRoot, skillPath);
    return readFile(absolute, "utf8");
  }

  /** One shared progressive-disclosure read; the install's skillPath, never caller file input,
   * selects the skill folder. Unknown/refused files produce a recoverable model-facing note. */
  async function readInstalledSkillFile(
    { packageRoot, skillPath }: { readonly packageRoot: string; readonly skillPath: string },
    options: { readonly file?: string } = {},
  ): Promise<SkillFileResult> {
    try {
      const skillRoot = path.dirname(await assertContainedOnDisk(packageRoot, skillPath));
      return await createSkillFileReader({ skillRoot, filesystem: ports.filesystem }).read({}, options);
    } catch {
      return { text: "", files: [], note: "File request refused: the installed skill folder is missing, unreadable, or outside the package. Valid supporting files: (none)." };
    }
  }

  /** The server ids declared in one installed package's `mcp.json`, regardless of whether each one's
   * own transport shape validated. Kept separate for callers that only need ids and should not pay for
   * (or receive) transport configuration — the ids-only/full-config split between listing a server
   * and launching one. @complexity See readInstalledMcpConfig. */
  async function readInstalledMcpServerIds(packageRoot: string): Promise<readonly string[]> {
    const config = await readInstalledMcpConfig(packageRoot);
    return config?.serverIds ?? [];
  }

  /** The full, validated transport configuration of every server whose shape validated — needed by
   * any caller that must actually LAUNCH a server (trust classification, federation wiring). A server
   * present in readInstalledMcpServerIds but absent here declared an unrecognized `type` or lacked a
   * required field — fail-open per `manifest.ts`'s own contract. `{}` under every condition
   * readInstalledMcpConfig tolerates. @complexity See readInstalledMcpConfig. */
  async function readInstalledMcpServers(packageRoot: string): Promise<Readonly<Record<string, McpServerConfig>>> {
    const config = await readInstalledMcpConfig(packageRoot);
    if (!config) return {};
    // A remote-controlled name must remain an ordinary key, including __proto__.
    const servers: Record<string, McpServerConfig> = Object.create(null);
    for (const [key, server] of Object.entries(config.servers)) {
      try {
        const resolved = server.type === "stdio"
          ? await resolveStdioWorkingDirectory({ server, packageRoot, contain: assertContainedOnDisk })
          : config.imported ? { ...server, authMode: "oauth" as const } : server;
        const loginProxy = !ports.includeLoginProxyServers && config.loginProxyServerIds.has(key);
        servers[key] = loginProxy ? { ...resolved, loginProxy } : resolved;
      } catch {
        // A path escaping this package must not affect the other declared connections.
        ports.onEvent?.({ event: 'agent-plugin-metadata-warning', message: 'A plugin MCP working directory could not be resolved inside its package.' });
      }
    }
    return servers;
  }

  return { classifyAgentPluginMcpServerTrust, readInstalledSkillMarkdown, readInstalledSkillFile, readInstalledMcpServerIds, readInstalledMcpServers };
}

const instances = new WeakMap<AgentPluginLifecyclePorts, ReturnType<typeof buildModule>>();
/** Internal composition; one state/queue instance per injected host context. */
export function createCapabilityProjectionModule(ports: AgentPluginLifecyclePorts, _optional: Record<string, never> = {}) {
  let instance = instances.get(ports);
  if (!instance) { instance = buildModule(ports); instances.set(ports, instance); }
  return instance;
}
