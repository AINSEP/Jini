import { parse } from 'smol-toml';
import { getRecord } from '../../json-event-stream-shared.js';
import { JINI_MCP_SERVER_KEY } from './contracts.js';

/** A run with personal MCP off that Codex cannot keep to the bridge alone: refused, never run with a leak. */
export class CodexMcpIsolationError extends Error {
  constructor(message: string, readonly kind: 'invalid-toml' | 'trusted-project' | 'server-entry' | 'inline-server' = 'server-entry') {
    super(message);
  }
}

const ISOLATION_REFUSALS: Record<CodexMcpIsolationError['kind'], string> = {
  'invalid-toml': 'The personal configuration is not valid TOML, so its MCP servers cannot be checked.',
  'trusted-project': 'The personal configuration trusts projects in a way that cannot be removed safely.',
  'server-entry': 'The personal configuration declares MCP servers that cannot be removed safely.',
  'inline-server': 'Move each inline MCP server declaration into its own [mcp_servers.<name>] table so it can be disabled safely.',
};

/** Public copy for an isolation category, independent of the file paths in its diagnostic. */
export function codexIsolationFailureCopy({ kind }: { kind: CodexMcpIsolationError['kind'] }): string {
  return codexIsolationRefusalMessage({ reason: ISOLATION_REFUSALS[kind] });
}

/** The user-facing refusal for a {@link CodexMcpIsolationError} reason. */
export function codexIsolationRefusalMessage({ reason }: { reason: string }, _optional: Record<string, never> = {}): string {
  return `Codex can't run with 'Your MCP servers' off: ${reason} Turn it on in the assistant settings, or choose Claude.`;
}

/**
 * Parses one Codex config layer with a real TOML parser, so no spelling (quoted or escaped keys,
 * dotted keys, inline tables, or a `[header]`-shaped line inside a multi-line string or array)
 * hides a server from the check. A file that does not parse is refused: what it declares can't be
 * known, and Codex could not load it either.
 * @complexity O(n) in the file length.
 */
function parseCodexLayer({ raw, path }: { raw: string; path: string }, _optional = {}): Record<string, unknown> {
  // Codex isolation is a default security boundary; its parser must ship with the daemon.
  try {
    return parse(raw);
  } catch {
    throw new CodexMcpIsolationError(`${path} isn't valid TOML, so its MCP servers can't be checked.`, 'invalid-toml');
  }
}

/**
 * Refuses a layer that trusts a project. Codex loads a project's `.codex/config.toml` only when the
 * config merged below it trusts that project (codex-rs `config/src/loader/mod.rs` L:1098-1125), so
 * with no `projects` table anywhere no project layer, worktree root or root-marker range can add a
 * server. Parsed, so a dotted, inline or escaped spelling is caught too.
 */
function assertTrustsNoProject(config: Record<string, unknown>, path: string): void {
  if ('projects' in config) throw new CodexMcpIsolationError(`${path} trusts projects in a way that can't be removed safely.`, 'trusted-project');
}

/**
 * The real home config must parse before its line-based rewrite ({@link buildCodexHomeConfigToml})
 * is trusted: a malformed block the rewrite drops would otherwise hide that the line scan misread
 * the file. A missing file (`undefined`) is fine.
 * @throws {@link CodexMcpIsolationError} when it isn't valid TOML.
 */
export function assertCodexHomeConfigParses({ raw, path }: { readonly raw: string | undefined; readonly path: string }): void {
  if (raw !== undefined) parseCodexLayer({ raw, path });
}

/**
 * The staged home config, parsed: it must declare no MCP server but the bridge and trust no
 * project. The home rewrite ({@link buildCodexHomeConfigToml}) is line-based so every other byte
 * survives, so a server or trust entry it cannot see (an escaped header, a dotted root key) or a
 * multi-line value a fake header split is refused here instead of staged. O(n) in the config length.
 * @throws {@link CodexMcpIsolationError} when the staged config would not isolate the run.
 */
export function assertStagedHomeIsolated({ homeConfig, path }: { readonly homeConfig: string; readonly path: string }): void {
  const refusal = new CodexMcpIsolationError(`${path} declares MCP servers that can't be removed safely.`);
  let config: Record<string, unknown>;
  try {
    config = parseCodexLayer({ raw: homeConfig, path });
  } catch {
    throw refusal;
  }
  const servers = getRecord({ value: config.mcp_servers });
  const ids = servers ? Object.keys(servers) : [];
  if (ids.some(id => id !== JINI_MCP_SERVER_KEY)) throw refusal;
  assertTrustsNoProject(config, path);
}
