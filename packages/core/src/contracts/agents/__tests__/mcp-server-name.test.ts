import { expect, it } from 'vitest';
import { assertMcpServerName } from '../mcp-server-name.js';

it.each(['jini', 'acme-tools', 'Acme_2', 'x'.repeat(32)])('accepts %s', name => {
  expect(() => assertMcpServerName({ name })).not.toThrow();
});

it.each(['', 'two__parts', 'a b', 'a.b', 'a/b', 'x'.repeat(33)])('refuses %j and says what is allowed', name => {
  expect(() => assertMcpServerName({ name })).toThrow(`Invalid MCP server name ${JSON.stringify(name)}: use 1 to 32`);
});
