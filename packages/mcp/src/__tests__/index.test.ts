import { describe, expect, it } from 'vitest';
import * as mcp from '../index.js';

describe('@jini-ai/mcp public barrel', () => {
  it('re-exports the retained hosting, catalog, and agent-install surface', () => {
    const names = [
      'createMcpToolServer', 'startMcpHttpToolServer', 'createMcpHttpToolServerRuntime', 'MCP_HTTP_SESSION_MODE_SUPPORTED',
      'assembleRunToolHost', 'buildToolIndex', 'handleToolCall', 'getActiveContextTool',
      'searchToolsTool', 'searchComponentsTool', 'describeComponentTool',
      'installOwnedJsonAgent', 'planAgentInstall',
    ] as const;
    for (const n of names) {
      expect(mcp[n as keyof typeof mcp], `missing export: ${n}`).toBeDefined();
    }
  });

  it('re-exports the tool-catalog discovery defs as the same objects the server module defines', async () => {
    const source = await import('../server/tools/tool-catalog-tools.js');
    expect(mcp.searchToolsTool).toBe(source.searchToolsTool);
  });

  it('keeps the hosted catalog tools usable under their wire names', async () => {
    const { TOOL_CATALOG_TOOLS, describeToolTool } = await import('../server/tools/tool-catalog-tools.js');
    expect(TOOL_CATALOG_TOOLS.map((t) => t.name)).toEqual(['search_tools', 'describe_tool']);
    expect(typeof mcp.searchToolsTool.handler).toBe('function');
    expect(typeof describeToolTool.handler).toBe('function');
  });
});

// The OAuth engine has a separate package; the protocol adapter must not restore its retired copy.
it('keeps the retired OAuth implementation off the root surface', () => {
  for (const name of ['generateCodeVerifier', 'deriveCodeChallenge', 'generateState', 'discoverProtectedResource',
    'discoverAuthServer', 'registerClient', 'getOrRegisterClient', 'buildAuthorizeUrl', 'exchangeCodeForToken',
    'refreshAccessToken', 'PendingAuthCache', 'beginAuth']) {
    expect(Object.prototype.hasOwnProperty.call(mcp, name), name).toBe(false);
  }
});
