import type { ToolExecutionContext, ToolExecutionOptions, ToolRegistration } from '@jini-ai/core';
import type { SqliteMemoryStore } from './sqlite.js';
import type { MemorySearchHandler } from './unified-search.js';
import { buildMemoryRegistrations } from './tools.js';

interface MemoryCapability {
  readonly store: SqliteMemoryStore;
  readonly search?: MemorySearchHandler;
  readonly registrations?: readonly ToolRegistration[];
  readonly executionOptions?: ToolExecutionOptions;
  readonly appId?: string;
  readonly principal: ToolExecutionContext['principal'];
}

export function memoryTool(id: string) {
  function withWorkspace(workspace?: MemoryCapability) {
    return {
      async invoke({ input, signal, capabilities }: {
        input: unknown; signal?: AbortSignal; capabilities?: { memory?: MemoryCapability };
      }) {
        signal?.throwIfAborted();
        const memory = workspace ?? capabilities?.memory;
        if (!memory) return { error: 'Memory is unavailable.' };
        return invokeBound(memory, id, input, signal);
      },
    };
  }
  return { ...withWorkspace(), withWorkspace };
}

async function invokeBound(memory: MemoryCapability, id: string, input: unknown, signal?: AbortSignal) {
  const registration = (memory.registrations ?? buildMemoryRegistrations(memory)).find(tool => tool.descriptor.id === id);
  if (!registration) return { error: 'Unknown memory operation.' };
  try {
    return await registration.handler({
      input, principal: memory.principal, run: { id: 'memory' }, executionId: 'memory',
      signal: signal ?? new AbortController().signal,
    }, memory.executionOptions);
  } catch (error) {
    if (error instanceof Error && error.name === 'ToolInputError') return { error: error.message };
    throw error;
  }
}
