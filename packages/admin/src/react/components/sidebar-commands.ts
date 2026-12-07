import { optionalString, requireString, ToolInputError } from '@jini-ai/core';
import type { CapabilityDef } from '@jini-ai/core/contracts/capabilities';
import { orFallback } from '@jini-ai/core/errors/idioms';
import type { SidebarAction, SidebarCustomizationOptions } from './sidebar-preferences.js';

const reorder = 'sidebar.reorder';
const setVisibility = 'sidebar.set_visibility';
const capabilities: readonly CapabilityDef[] = [
  {
    id: reorder, surface: 'session', risk: 'write',
    description: 'Move a sidebar link by item ID, to a zero-based index or to the end of a destination group. Hidden links count toward the index.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['itemId'], properties: {
      itemId: { type: 'string' }, groupId: { type: 'string' }, index: { type: 'number' },
    } },
  },
  {
    id: setVisibility, surface: 'session', risk: 'write',
    description: 'Show or hide a sidebar link by item ID without changing its route or permissions.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['itemId', 'visible'], properties: {
      itemId: { type: 'string' }, visible: { type: 'boolean' },
    } },
  },
];

function parseAction(id: string, args: Record<string, unknown>): SidebarAction {
  const itemId = requireString({ input: args, key: 'itemId' });
  if (id === setVisibility && typeof args['visible'] === 'boolean') {
    return { type: 'visibility', itemId, visible: args['visible'] };
  }
  const index = args['index'];
  const groupId = optionalString({ input: args, key: 'groupId' });
  if (id === reorder && (index === undefined || typeof index === 'number')) {
    if (index === undefined && groupId === undefined) throw new ToolInputError({ message: 'Specify a sidebar index or destination group.' });
    return { type: 'reorder', move: { itemId, groupId, index } };
  }
  throw new ToolInputError({ message: 'Supply a valid sidebar move or visibility change.' });
}

export function registerSidebarCommands({ agent, apply }: {
  agent: NonNullable<SidebarCustomizationOptions['agent']>;
  apply: (action: SidebarAction) => Promise<boolean>;
}): () => void {
  const lifetime = new AbortController();
  const execute = async ({ id, args }: { id: string; args: Record<string, unknown> }) => {
    if (lifetime.signal.aborted || !agent.isEnabled()) throw new ToolInputError({ message: 'Sidebar agent access is disabled or closed.' });
    return { saved: await apply(parseAction(id, args)) };
  };
  // The host supplies the same WebMCP model context used by admin page tools. Aborting removes
  // these instance-bound tools when the sidebar unmounts or the host replaces its collaborators.
  const tools = agent.toWebMcpTools({ capabilities, execute }, { signal: lifetime.signal });
  for (const tool of tools) {
    void orFallback({
      work: () => agent.modelContext.registerTool({ tool }, tool.registerOptions),
      fallback: undefined, step: 'Register optional sidebar browser tool',
    });
  }
  return () => lifetime.abort();
}
