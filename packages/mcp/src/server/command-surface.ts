import { buildCommandRecovery } from '@jini-ai/core/tool-command-validation';
import { isReadOnlyTool, normalizeToolInput, projectFailedBatch, ToolInputError, type ToolDescriptor } from '@jini-ai/core';
import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { toolCallText } from '@jini-ai/core/tool-call-text';
import { buildToolIndex, commandRecoveryResult, handleToolCall } from './tool-protocol.js';
import { inspectCommand } from './command-validation.js';
import { safeDiagnostic } from './daemon-client.js';
import { createToolCatalogTools, type ToolCatalogBinding } from './tools/tool-catalog-tools.js';
import { createExecuteDelegatedToolTool, createExecuteReadonlyDelegatedToolTool, type BoundCommandCall } from './tools/delegated-tool.js';
import type { CallToolResult } from './adapters/sdk-wire.js';
import type { ToolResultContentBlock } from '@jini-ai/core/contracts/tool-result-block';

export interface CommandSurfaceHost {
  /** Registry snapshot for this caller. App bindings validate examples before advertising tools. */
  readonly commands: readonly ToolDescriptor[];
  /** Search and describe must be scoped to the same caller as dispatch. */
  readonly catalog: ToolCatalogBinding;
  /** The same authorization/approval/audit/undo/idempotency path the host already uses. */
  readonly dispatch: (call: BoundCommandCall) => unknown | Promise<unknown>;
  /** Optional preflight veto if discoverability and permission to invoke differ. No effects. */
  readonly admit?: (call: BoundCommandCall) => boolean | Promise<boolean>;
}

const ownerLogger = createConsoleLogger({ prefix: 'mcp' });

function reportUnavailableCommand({ id, reason }: { id: string; reason: string }): void {
  const message = safeDiagnostic({ text: reason }, { diagnosticToolIds: [id] });
  orFallbackSync({ work: () => ownerLogger.warn({ message }), fallback: undefined, step: 'Report unavailable MCP command' });
}

function commandAvailability(commands: readonly ToolDescriptor[]) {
  const commandsById = new Map<string, ReturnType<typeof inspectCommand>>();
  for (const descriptor of commands) {
    if (commandsById.has(descriptor.id)) throw new Error(`Duplicate command ${descriptor.id}.`);
    const availability = inspectCommand(descriptor, { generateExample: false });
    commandsById.set(descriptor.id, availability);
    if ('reason' in availability) reportUnavailableCommand({ id: descriptor.id, reason: availability.reason });
  }
  return commandsById;
}

/** The same scoped meta-tool definitions and call path work with MCP or a provider tool loop. */
export function createCommandSurface(host: CommandSurfaceHost) {
  const commands = commandAvailability(host.commands);
  const describe: ToolCatalogBinding['describe'] = async ({ id }) => {
    const entry = await host.catalog.describe({ id });
    if (entry?.id !== id) return null;
    const contract = commands.get(id)?.descriptor;
    if (!contract) return entry.inputSchema == null ? entry : null;
    return { ...entry, ...contract, ...(entry.readOnly === false ? { readOnly: false } : {}) };
  };
  const dispatch = async (call: BoundCommandCall) => {
    const descriptor = await describe({ id: call.toolId });
    const availability = commands.get(call.toolId);
    if (!descriptor || !availability || (call.requireReadOnly && !isReadOnlyTool({ descriptor })) || (host.admit && !await host.admit(call))) {
      throw new ToolInputError({ message: 'This command is unavailable for this caller.' });
    }
    if ('reason' in availability) throw new ToolInputError({ message: availability.reason });
    if (descriptor.unavailableReason !== undefined) throw new ToolInputError({ message: descriptor.unavailableReason });
    const { command } = availability;
    const { input } = await normalizeToolInput({ input: call.input, registration: { descriptor } }, { deferUnknownFields: true });
    const issues = command.validate(input);
    if (issues.length) return commandRecoveryResult({ recovery: buildCommandRecovery({ command, issues }) });
    return boundCommandResult(await host.dispatch({ ...call, input }));
  };
  const options = { dispatch };
  const tools = [
    ...createToolCatalogTools({ search: (...args) => host.catalog.search(...args), describe }, {
      executeInstruction: ({ descriptor }) => toolCallText({ toolId: descriptor.id }, { readOnly: isReadOnlyTool({ descriptor }) }),
    }),
    createExecuteDelegatedToolTool({ runId: '' }, options),
    createExecuteReadonlyDelegatedToolTool({ runId: '' }, options),
  ];
  const index = buildToolIndex({ tools });
  const call = ({ name, input, signal }: { name: string; input?: unknown; signal?: AbortSignal }): Promise<CallToolResult> =>
    handleToolCall({ name, tools: index, ctx: { baseUrl: '', fetchImpl: fetch, ...(signal === undefined ? {} : { signal }) } }, { rawArgs: input as Record<string, unknown> });
  const providerTools = tools.map(({ name, description, inputSchema }) => ({ id: name, description, inputSchema }));
  const executeTool = async (request: Parameters<typeof call>[0]) => providerResult(await call(request));
  return { tools, call, providerTools, executeTool };
}

function boundCommandResult(output: unknown): unknown {
  const failed = projectFailedBatch({ output });
  if (!failed) return output;
  return { ...failed.fields, content: failed.imageContent ?? [{ type: 'text', text: JSON.stringify(failed.output) }] };
}

function providerResult({ content, isError }: CallToolResult): { content: string | ToolResultContentBlock[]; isError?: boolean } {
  const blocks = content.filter((block): block is ToolResultContentBlock => block.type === 'text' || block.type === 'image');
  const modelContent = blocks.some(block => block.type === 'image') ? blocks : blocks.map(block => block.type === 'text' ? block.text : '').join('\n');
  return { content: modelContent, ...(isError === undefined ? {} : { isError }) };
}
