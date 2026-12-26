import type { ToolExecutionContext } from '@jini-ai/core';
import type { SqliteMemoryStore } from './sqlite.js';
import type { MemorySearchHandler } from './unified-search.js';
import { buildMemoryRegistrations } from './tools.js';

interface MemoryCapability {
  readonly store: SqliteMemoryStore;
  readonly search?: MemorySearchHandler;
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
        const registration = buildMemoryRegistrations(memory).find(tool => tool.descriptor.id === id);
        if (!registration) return { error: 'Unknown memory operation.' };
        try {
          return await registration.handler({
            input, principal: memory.principal, run: { id: 'memory' }, executionId: 'memory',
            signal: signal ?? new AbortController().signal,
          });
        } catch (error) {
          if (error instanceof Error && error.name === 'ToolInputError') return { error: error.message };
          throw error;
        }
      },
    };
  }
  return { ...withWorkspace(), withWorkspace };
}
