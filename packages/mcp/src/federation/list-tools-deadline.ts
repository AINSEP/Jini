import { McpProtocolError } from "./mcp-protocol.js";
import type { McpSessionPort, RemoteToolDescriptor, ToolListBudget } from "./ports.js";

/**
 * Lists a session's tools within `timeoutMs`, or rejects.
 *
 * The deadline covers the entire listing and cancels the outstanding request.
 * @param required.session - The connected session to list.
 * @param required.timeoutMs - The whole drain's time budget.
 * @throws {McpProtocolError} `MCP_TOOLS_LIST_TIMEOUT` when the drain outlives `timeoutMs`, or
 * whatever `listTools` itself rejects with.
 * @complexity O(p) in `tools/list` pages, plus one timer.
 */
export async function listToolsWithin(
  { session, timeoutMs, budget }: { readonly session: McpSessionPort; readonly timeoutMs: number; readonly budget?: ToolListBudget | undefined },
  _optional: Record<string, never> = {},
): Promise<RemoteToolDescriptor[]> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new McpProtocolError({
        message: `mcp-federation: tools/list did not finish within ${timeoutMs}ms (the connection's connectTimeoutMs)`,
        code: "MCP_TOOLS_LIST_TIMEOUT",
      });
      reject(error);
      controller.abort(error);
    }, timeoutMs);
  });
  return Promise.race([Promise.resolve().then(() => session.listTools({ signal: controller.signal, ...(budget ? { budget } : {}) })), deadline]).finally(() => clearTimeout(timer));
}
