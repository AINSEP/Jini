type Call = { name: string; input: unknown };

/** Display-only call and, when present, the transport's inner call to correlate with the bridge. */
export type ToolPresentation = Call & { wrapper?: Call };

// A saved transport envelope must name both server and tool before unwrapping.
function hasMcpToolNames(args: Record<string, unknown>, _optional = {}): args is Record<string, unknown> & { ServerName: string; ToolName: string } {
  return typeof args.ServerName === 'string' && args.ServerName.length !== 0
    && typeof args.ToolName === 'string' && args.ToolName.length !== 0;
}

/** Resolve CLI argument dialects at one boundary. Raw/persisted events remain untouched.
 * Pure; O(k) only when an adapter copies k argument keys, otherwise O(1).
 */
export function toolPresentation(call: Call, _options: Record<string, never> = {}): ToolPresentation {
  const { name, input } = call;
  if (input === null || typeof input !== 'object') return call;
  const args = input as Record<string, unknown>;
  if (name === 'read_file' && typeof args.Path === 'string') {
    return { name, input: { ...args, file_path: args.Path } };
  }
  if (name !== 'call_mcp_tool' || !hasMcpToolNames(args)) return call;
  const inner = { name: args.ToolName, input: args.Arguments };
  return { ...inner, wrapper: inner };
}
