import { McpProtocolError } from "./mcp-protocol.js";
import type { McpSessionPort, RemoteToolDescriptor } from "./ports.js";

/**
 * Lists a session's tools within `timeoutMs`, or rejects.
 *
 * Why this exists: `drainToolsList` has no page-count limit (a real catalog may span many pages)
 * and only refuses a cursor it has already seen. A remote that hands out a fresh `nextCursor`
 * forever would otherwise hold this connection's boot, or an operator's probe, open with no end.
 * A time bound keeps every tool of a large but finite catalog and still ends that loop.
 * `connectTimeoutMs` is the bound callers pass: `ports.ts` already documents it as covering the
 * initialize+list handshake.
 *
 * On rejection the drain keeps running until the caller closes the session, which every caller
 * does in its own failure path; the closed session refuses the drain's next request and ends it.
 *
 * @param required.session - The connected session to list.
 * @param required.timeoutMs - The whole drain's time budget.
 * @throws {McpProtocolError} `MCP_TOOLS_LIST_TIMEOUT` when the drain outlives `timeoutMs`, or
 * whatever `listTools` itself rejects with.
 * @complexity O(p) in `tools/list` pages, plus one timer.
 */
export async function listToolsWithin(
  { session, timeoutMs }: { readonly session: McpSessionPort; readonly timeoutMs: number },
  _optional: Record<string, never> = {},
): Promise<RemoteToolDescriptor[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new McpProtocolError({
      message: `mcp-federation: tools/list did not finish within ${timeoutMs}ms (the connection's connectTimeoutMs); the remote may be handing out new cursors forever (MCP_TOOLS_LIST_TIMEOUT)`,
      code: "MCP_TOOLS_LIST_TIMEOUT",
    })), timeoutMs);
  });
  return Promise.race([session.listTools(), deadline]).finally(() => clearTimeout(timer));
}
