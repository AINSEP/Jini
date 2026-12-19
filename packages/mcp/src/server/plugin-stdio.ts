import type { Readable, Writable } from 'node:stream';
import { parseMcpToolInputSchema } from './adapters/sdk-wire.js';
import type { McpToolDef } from './tool-protocol.js';
import { createMcpToolServer, type McpToolServerOptions } from './tool-server.js';

export interface StdioPluginTool {
  readonly description?: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations?: McpToolDef['annotations'];
  readonly run: (args: Record<string, unknown>, signal: AbortSignal) => object | Promise<object>;
}

export interface StdioPluginOptions {
  readonly stdin?: Readable;
  readonly stdout?: Writable;
  readonly idleMs?: number;
  readonly maxFrameBytes?: number;
  readonly onClose?: () => void | Promise<void>;
}

function adaptTool(name: string, tool: StdioPluginTool): McpToolDef {
  return {
    name,
    description: tool.description ?? name,
    inputSchema: parseMcpToolInputSchema({ toolId: name, inputSchema: tool.inputSchema }),
    ...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
    async handler({ args, ctx }) {
      const result = await tool.run(args, ctx.signal ?? new AbortController().signal);
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
    },
  };
}

/** Serve a local plugin's named handlers over stdio until the client disconnects. */
export async function servePluginStdio(
  { tools, serverInfo }: {
    tools: Readonly<Record<string, StdioPluginTool>>;
    serverInfo: { name: string; version: string };
  },
  { onClose, ...options }: StdioPluginOptions = {},
): Promise<void> {
  const hosting: McpToolServerOptions = { maxFrameBytes: 1024 * 1024, ...options };
  try {
    const server = createMcpToolServer({
      ...serverInfo,
      resolveBaseUrl: () => '',
      tools: Object.entries(tools).map(([name, tool]) => adaptTool(name, tool)),
    }, hosting);
    await server.run({});
  } finally {
    await onClose?.();
  }
}
