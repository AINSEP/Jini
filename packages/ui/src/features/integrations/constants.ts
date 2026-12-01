import type { McpClientDescriptor } from './types.js';

export const MCP_CLIENTS: readonly McpClientDescriptor[] = [
  { id: 'claude', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'vscode', label: 'VS Code' },
  { id: 'antigravity', label: 'Antigravity' },
  { id: 'zed', label: 'Zed' },
  { id: 'windsurf', label: 'Windsurf' },
];

export const DEFAULT_MCP_CLIENT_ID = 'claude';
