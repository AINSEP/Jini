type Call = { name: string; input: unknown };

/** Display-only call and, when present, the transport's inner call to correlate with the bridge. */
export type ToolPresentation = Call & { wrapper?: Call };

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
  // A saved transport envelope must name both server and tool before unwrapping.
  if (name !== 'call_mcp_tool' || typeof args.ServerName !== 'string' || args.ServerName.length === 0
    || typeof args.ToolName !== 'string' || args.ToolName.length === 0) return call;
  const inner = { name: args.ToolName, input: args.Arguments };
  return { ...inner, wrapper: inner };
}
