export const META_TOOLS = Object.freeze({
  search: 'search_tools',
  describe: 'describe_tool',
  execute: 'execute_delegated_tool',
  executeReadonly: 'execute_readonly_delegated_tool',
} as const);

export const COMMAND_SURFACE_GUIDANCE = 'Find commands with search_tools. Never invent a tool. If a search at the default limit finds nothing useful, search again with a higher limit before saying you cannot do it. Use describe_tool for the input schema and example when the signature is unclear. Call execute_readonly_delegated_tool for read-only commands and execute_delegated_tool for other commands. Send input under input. If the result supplies field fixes, use them to correct the input. If a command needs user action, tell the user what to do.';

/** Produce the same nested request a model would send, with no privileged bypass. */
export function scriptedCall(commandId: string, input: Record<string, unknown>) {
  return { name: META_TOOLS.execute, input: { toolId: commandId, input } };
}
