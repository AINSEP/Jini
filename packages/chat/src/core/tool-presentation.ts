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

/** Read the delegated call from the bounded transcript copy. The gateway validates the live call. */
export function delegatedCall({ input }: { input: unknown }, _options: Record<string, never> = {}): { name: string; input: unknown } | undefined {
  const outer = transcriptArgumentObject({ input });
  if (!outer) return undefined;
  const args = delegatedTranscriptEnvelope({ outer });
  if (typeof args.toolId !== 'string' || !args.toolId) return undefined;
  const fields = Object.hasOwn(args, 'input') ? args.input : args.args;
  return { name: args.toolId, input: transcriptArgumentObject({ input: fields }) ?? fields };
}

function delegatedTranscriptEnvelope({ outer }: { outer: Record<string, unknown> }): Record<string, unknown> {
  const keys = Object.keys(outer);
  const key = keys[0];
  // A sole wrapper key can carry the whole call. Keep mixed objects in their original shape.
  if (keys.length !== 1 || (key !== 'args' && key !== 'input' && key !== 'arguments')) return outer;
  return transcriptArgumentObject({ input: outer[key] }) ?? outer;
}

function transcriptArgumentObject({ input }: { input: unknown }): Record<string, unknown> | undefined {
  // A malformed string can be saved alongside a gateway error. Leave it available for inspection.
  if (typeof input === 'string') {
    try { input = JSON.parse(input) as unknown; }
    catch { return undefined; }
  }
  return input !== null && typeof input === 'object' && !Array.isArray(input)
    ? input as Record<string, unknown> : undefined;
}
