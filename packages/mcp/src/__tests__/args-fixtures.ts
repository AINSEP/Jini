import type { McpToolServerRequiredArgs, McpToolServerOptions } from '../server/tool-server.js';
import type { CreateExecuteDelegatedToolToolRequiredArgs, CreateExecuteDelegatedToolToolOptions } from '../server/tools/delegated-tool.js';

// Keep legacy behavior fixtures intact while passing only required fields in argument one.
export function splitServerFixture(fixture: McpToolServerRequiredArgs & McpToolServerOptions): [McpToolServerRequiredArgs, McpToolServerOptions] {
  const { name, version, tools, resolveBaseUrl, ...options } = fixture;
  return [{ name, version, tools, resolveBaseUrl }, options];
}
export function splitGatewayFixture(fixture: CreateExecuteDelegatedToolToolRequiredArgs & CreateExecuteDelegatedToolToolOptions): [CreateExecuteDelegatedToolToolRequiredArgs, CreateExecuteDelegatedToolToolOptions] {
  const { runId, ...options } = fixture;
  return [{ runId }, options];
}
