/**
 * @module antigravity/acp-tool-frames
 * Reads agy's own `agy acp` tool frames for the run record. agy names each call and reports the ACP kind
 * `execute` for MCP calls too, so the kind alone would record a host tool call as a shell command.
 */
import { homedir } from 'node:os';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';
import type { AcpToolFrameReader, AcpToolFrameReading } from '@jini-ai/core/contracts/agents';
import { nativeTool } from './event-stream.js';

type Fields = Record<string, unknown>;

const record = (value: unknown): Fields =>
  (value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {});

/** The argument that names what each of these tools did: the only one recorded, as in print mode. */
const RECORDED_ARGUMENT: ReadonlyMap<string, string> = new Map([
  ['run_command', 'CommandLine'], ['write_to_file', 'TargetFile'],
  ['replace_file_content', 'TargetFile'], ['multi_replace_file_content', 'TargetFile'],
]);

/** A call to any MCP server, under its server and tool name. The host records calls to its own server
 * when they arrive there, so a successful one adds nothing. agy's failed frame does not say whether the
 * call arrived, so a failed one is shown and names the host tool for the chat to fold. */
function mcpToolCall({ args, hostMcpServerName }: { args: Fields; hostMcpServerName: string | undefined }): AcpToolFrameReading | undefined {
  const { ServerName: server, ToolName: tool } = args;
  if (typeof server !== 'string' || !server || typeof tool !== 'string' || !tool) return;
  return {
    name: `mcp__${server}__${tool}`,
    input: record(args.Arguments),
    ...(server === hostMcpServerName ? { quietUnlessFailed: true, hostToolName: tool } : {}),
  };
}

/** agy reads a tool's schema file from its own folder before calling the tool. Only that folder, for the
 * host's server, is its housekeeping; every other read is left to show. */
function hostSchemaRead({ path, hostMcpServerName }: { path: unknown; hostMcpServerName: string | undefined }): AcpToolFrameReading | undefined {
  if (hostMcpServerName === undefined || typeof path !== 'string' || !isAbsolute(path) || extname(path) !== '.json') return;
  if (dirname(resolve(path)) !== join(homedir(), '.gemini', 'antigravity-cli', 'mcp', hostMcpServerName)) return;
  return { name: 'Read', input: { file_path: path }, quietUnlessFailed: true };
}

export const readAntigravityAcpToolFrame: AcpToolFrameReader = ({ frame, hostMcpServerName }) => {
  const { name } = frame;
  if (typeof name !== 'string') return;
  const args = record(frame.rawInput);
  if (name === 'call_mcp_tool') return mcpToolCall({ args, hostMcpServerName });
  if (name === 'read_file') return hostSchemaRead({ path: args.Path, hostMcpServerName });
  const argument = RECORDED_ARGUMENT.get(name);
  if (argument === undefined || typeof args[argument] !== 'string') return;
  return nativeTool({ name, parameters: args });
};
