import type { McpClientId, McpClientSnippet, McpInstallInfo, McpInstallPlatform, McpStdioServerConfig } from './types.js';

/** Path hint per OS — a Windows user shouldn't see a `~/...` path their
 *  shell won't expand, and vice versa. */
export function homeConfigPath({ platform, posix, windows }: { platform: McpInstallPlatform; posix: string; windows: string }, _optional: Record<string, never> = {}): string {
  return platform === 'win32' ? windows : posix;
}

export function commandPaletteShortcut({ platform }: { platform: McpInstallPlatform }, _optional: Record<string, never> = {}): string {
  return platform === 'darwin' ? '⌘⇧P' : 'Ctrl+Shift+P';
}

export function settingsShortcut({ platform }: { platform: McpInstallPlatform }, _optional: Record<string, never> = {}): string {
  return platform === 'darwin' ? '⌘,' : 'Ctrl+,';
}

/**
 * `btoa()` requires every input character be representable in Latin-1
 * (codepoints 0-255). A home directory containing non-Latin-1 characters
 * (e.g. an accented username) trips that and throws
 * `InvalidCharacterError`. UTF-8-encode the string into bytes first, then
 * map each byte back to a Latin-1 char before base64'ing.
 */
export function utf8Btoa({ s }: { s: string }, _optional: Record<string, never> = {}): string {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

export function buildMcpStdioServerConfig(info: McpInstallInfo): McpStdioServerConfig {
  const env = info.env && Object.keys(info.env).length > 0 ? info.env : undefined;
  return {
    command: info.command,
    args: info.args,
    ...(env ? { env } : {}),
  };
}

/** A `[mcp_servers.<serverName>.env]` TOML block, or `''` when there's no env. */
export function buildCodexEnvToml({ serverName, info }: { serverName: string; info: McpInstallInfo }, _optional: Record<string, never> = {}): string {
  const entries = Object.entries(info.env ?? {});
  if (entries.length === 0) return '';
  const lines = entries.map(([key, value]) => `${key} = ${JSON.stringify(value)}`).join('\n');
  return `\n\n[mcp_servers.${serverName}.env]\n${lines}`;
}

/** The `{"mcpServers": {"<serverName>": {...}}}` shape shared by Cursor,
 *  Antigravity, and Windsurf. */
export function buildSharedMcpJson({ serverName, info }: { serverName: string; info: McpInstallInfo }, _optional: Record<string, never> = {}): string {
  const inner = buildMcpStdioServerConfig(info);
  const innerJson = JSON.stringify(inner, null, 2)
    .split('\n')
    .map((line, i) => (i === 0 ? line : `    ${line}`))
    .join('\n');
  return `{\n  "mcpServers": {\n    "${serverName}": ${innerJson}\n  }\n}`;
}

export function buildClaudeCliSnippet({ serverName, info }: { serverName: string; info: McpInstallInfo }, _optional: Record<string, never> = {}): string {
  const inner = JSON.stringify(buildMcpStdioServerConfig(info));
  return `claude mcp add-json --scope user ${serverName} '${inner}'`;
}

export function buildCodexTomlSnippet({ serverName, info }: { serverName: string; info: McpInstallInfo }, _optional: Record<string, never> = {}): string {
  return `[mcp_servers.${serverName}]\ncommand = ${JSON.stringify(info.command)}\nargs = ${JSON.stringify(info.args)}${buildCodexEnvToml({ serverName, info })}`;
}

export function buildVsCodeSnippet({ serverName, info }: { serverName: string; info: McpInstallInfo }, _optional: Record<string, never> = {}): string {
  const envPart = info.env && Object.keys(info.env).length > 0 ? `,\n      "env": ${JSON.stringify(info.env)}` : '';
  return `{\n  "servers": {\n    "${serverName}": {\n      "type": "stdio",\n      "command": ${JSON.stringify(info.command)},\n      "args": ${JSON.stringify(info.args)}${envPart}\n    }\n  }\n}`;
}

export function buildZedSnippet({ serverName, info }: { serverName: string; info: McpInstallInfo }, _optional: Record<string, never> = {}): string {
  const envPart = info.env && Object.keys(info.env).length > 0 ? `,\n      "env": ${JSON.stringify(info.env)}` : '';
  return `{\n  "context_servers": {\n    "${serverName}": {\n      "source": "custom",\n      "command": ${JSON.stringify(info.command)},\n      "args": ${JSON.stringify(info.args)}${envPart}\n    }\n  }\n}`;
}

/** A `cursor://anysphere.cursor-deeplink/mcp/install?...` one-click install link. */
export function buildCursorDeeplink({ serverName, info }: { serverName: string; info: McpInstallInfo }, _optional: Record<string, never> = {}): string {
  const inner = buildMcpStdioServerConfig(info);
  const encoded = utf8Btoa({ s: JSON.stringify(inner) });
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=${serverName}&config=${encoded}`;
}

/**
 * Whether a real one-click install/copy-paste-and-restart flow is currently
 * blocked because a prerequisite the daemon needs isn't in place — the
 * built CLI, or a Node.js runtime. Origin: the `!info.cliExists ||
 * !info.nodeExists` check duplicated across `IntegrationsSection`'s
 * deeplink-disable, `aria-disabled`, click-guard, and warning-card
 * conditions — collapsed to one predicate here instead of four inline
 * copies of the same expression.
 */
export function isMcpInstallPrerequisiteMissing(info: McpInstallInfo): boolean {
  return !info.cliExists || !info.nodeExists;
}

/**
 * Short install-method label per client ("CLI command" / "TOML config" /
 * "One-click install" / "JSON config") — origin: each `MCP_CLIENTS` entry's
 * `buildMethod` in `IntegrationsSection`. Every original `buildMethod`
 * implementation ignores its `info` argument (the label depends only on the
 * client, not the fetched install info), so this is a pure clientId lookup
 * rather than needing `McpInstallInfo` — callers that want the original's
 * "blank until install info has loaded" presentation gate this themselves.
 */
export function methodLabelForClient({ clientId }: { clientId: McpClientId }, _optional: Record<string, never> = {}): string {
  switch (clientId) {
    case 'claude':
      return 'CLI command';
    case 'codex':
      return 'TOML config';
    case 'cursor':
      return 'One-click install';
    case 'vscode':
    case 'antigravity':
    case 'zed':
    case 'windsurf':
      return 'JSON config';
    default: {
      const exhaustive: never = clientId;
      throw new Error(`Unknown MCP client id: ${String(exhaustive)}`);
    }
  }
}

function buildSharedJsonClientSnippet(
  { clientId, serverName, info, method }: {
    clientId: 'cursor' | 'antigravity' | 'windsurf';
    serverName: string;
    info: McpInstallInfo;
    method: McpClientSnippet['method'];
  },
): McpClientSnippet {
  const snippet = buildSharedMcpJson({ serverName, info });
  switch (clientId) {
    case 'cursor':
      return {
        snippet,
        language: 'json',
        method,
        instructionTemplate: 'Paste this into {path}, or use one-click install below.',
        instructionVars: { path: homeConfigPath({ platform: info.platform, posix: '~/.cursor/mcp.json', windows: '%USERPROFILE%\\.cursor\\mcp.json' }) },
        deeplink: buildCursorDeeplink({ serverName, info }),
      };
    case 'antigravity':
      return {
        snippet,
        language: 'json',
        method,
        instructionTemplate: 'Add this to your MCP server configuration.',
        instructionVars: {},
      };
    case 'windsurf':
      return {
        snippet,
        language: 'json',
        method,
        instructionTemplate: 'Paste this into {path}.',
        instructionVars: {
          path: homeConfigPath({
            platform: info.platform,
            posix: '~/.codeium/windsurf/mcp_config.json',
            windows: '%USERPROFILE%\\.codeium\\windsurf\\mcp_config.json',
          }),
        },
      };
  }
}

/**
 * Resolves the full install snippet + language + method label + (templated)
 * instruction copy + optional deeplink for one client. The instruction is
 * returned as an i18n template (`{path}`/`{shortcut}` placeholders) + its
 * resolved vars, not a final string — the component wraps it with `t()` so a
 * host can localize it, same convention as every other tab's copy.
 */
export function snippetForClient({ clientId, serverName, info }: { clientId: McpClientId; serverName: string; info: McpInstallInfo }, _optional: Record<string, never> = {}): McpClientSnippet {
  const method = methodLabelForClient({ clientId });
  switch (clientId) {
    case 'claude':
      return {
        snippet: buildClaudeCliSnippet({ serverName, info }),
        language: 'bash',
        method,
        instructionTemplate: 'Run this command in your terminal.',
        instructionVars: {},
      };
    case 'codex':
      return {
        snippet: buildCodexTomlSnippet({ serverName, info }),
        language: 'toml',
        method,
        instructionTemplate: 'Paste this into {path}.',
        instructionVars: { path: homeConfigPath({ platform: info.platform, posix: '~/.codex/config.toml', windows: '%USERPROFILE%\\.codex\\config.toml' }) },
      };
    case 'vscode':
      return {
        snippet: buildVsCodeSnippet({ serverName, info }),
        language: 'json',
        method,
        instructionTemplate: 'Open the command palette ({shortcut}), run "MCP: Add Server", and paste this.',
        instructionVars: { shortcut: commandPaletteShortcut({ platform: info.platform }) },
      };
    case 'zed':
      return {
        snippet: buildZedSnippet({ serverName, info }),
        language: 'json',
        method,
        instructionTemplate: 'Open settings ({shortcut}) and paste this into your context servers.',
        instructionVars: { shortcut: settingsShortcut({ platform: info.platform }) },
      };
    case 'cursor':
    case 'antigravity':
    case 'windsurf':
      return buildSharedJsonClientSnippet({ clientId, serverName, info, method });
  }
}
