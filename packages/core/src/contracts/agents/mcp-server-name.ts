/** The name a host gives its MCP tool server: a config key, a permission rule and part of a tool id. */
const MCP_SERVER_NAME = /^[A-Za-z0-9_-]{1,32}$/;

/**
 * Refuse a tool-server name that a CLI could not carry. `__` is the separator in `mcp__<server>__<tool>`,
 * so a name containing it cannot be told apart from the tool name after it.
 * @throws Error naming the value and what is allowed.
 * @complexity O(n) for n name characters.
 */
export function assertMcpServerName({ name }: { name: string }, _optional: Record<string, never> = {}): void {
  if (MCP_SERVER_NAME.test(name) && !name.includes('__')) return;
  throw new Error(`Invalid MCP server name ${JSON.stringify(name)}: use 1 to 32 letters, digits, "-" or "_", with no "__".`);
}
