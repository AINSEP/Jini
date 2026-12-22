/** The four meta tools are sent with every model request, so their size is a budget. */
import { expect, it } from 'vitest';
import { createCommandSurface } from '../../../index.js';
import { createExecuteDelegatedToolTool, createExecuteReadonlyDelegatedToolTool } from '../delegated-tool.js';
import { TOOL_CATALOG_TOOLS } from '../tool-catalog-tools.js';

const NAMES = ['search_tools', 'describe_tool', 'execute_delegated_tool', 'execute_readonly_delegated_tool'];
const bytes = (text: string): number => new TextEncoder().encode(text).byteLength;

it('keeps the command surface meta tool definitions under 4000 bytes together', () => {
  const surface = createCommandSurface({
    commands: [{ id: 'records.open', description: 'Open a record', readOnly: true, inputSchema: { type: 'object', properties: {} } }],
    dispatch: async () => ({}),
  });
  expect(surface.providerTools.map(tool => tool.id)).toEqual(NAMES);
  const sizes = surface.providerTools.map(({ id, description, inputSchema }) => bytes(JSON.stringify({ name: id, description, inputSchema })));
  expect(sizes.reduce((total, size) => total + size, 0)).toBeLessThan(4000);
});

it('keeps the daemon meta tool descriptions under 3400 bytes together', () => {
  const tools = [...TOOL_CATALOG_TOOLS,
    createExecuteDelegatedToolTool({ runId: 'run' }), createExecuteReadonlyDelegatedToolTool({ runId: 'run' })];
  expect(tools.map(tool => tool.name)).toEqual(NAMES);
  expect(tools.reduce((total, tool) => total + bytes(tool.description), 0)).toBeLessThan(3400);
});
