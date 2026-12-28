import { ToolInputError, type ToolPolicy, type ToolRegistration } from '@jini-ai/core';

export interface CodeModeOptions {
  /** IDs of read tools the host has reviewed for composition inside scripts. */
  readonly allowedToolIds: readonly string[];
  readonly policy: ToolPolicy;
  /** Isolated interpreter, such as `runToolScript` from `@jini-ai/sandbox/tool-script`.
   * It must report its own failures as errors named `ToolScriptError`. */
  readonly runScript: (required: {
    source: string;
    signal: AbortSignal;
    invoke: (call: { readonly toolId: string; readonly input: Record<string, unknown> }) => Promise<unknown>;
  }) => Promise<unknown>;
}

/** A script can transform JSON and coordinate reads. The existing executor owns every tool call. */
export function createCodeModeRegistration({ allowedToolIds, policy, runScript }: CodeModeOptions, _optional: Record<string, never> = {}): ToolRegistration {
  const allowed = new Set(allowedToolIds);
  allowed.delete('assistant.code');
  return {
    descriptor: {
      id: 'assistant.code',
      purpose: 'Run several read tools and combine their results in one script.',
      description: `Run a sandboxed JavaScript generator body. Yield [toolId, input] to call a read tool, then return the JSON result you need.
Use when: Several reads or data transformations would otherwise require multiple turns.
Don't use when: You need to change data or a single tool already returns the needed result.
Arguments: source is a generator body. Tool IDs must be allowed by the host and available in this run.
Returns: The JSON value returned by the script.
Side effects: Reads through each tool's existing permissions. Scripts have no host environment, filesystem or network access.
Fails when: The script is invalid, exceeds its limits, or a yielded tool call fails.
Keywords: combine reads, process tool results, code mode.
Examples: const rows = yield ['notes.search', { query: 'draft' }]; return rows;`,
      readOnly: true,
      sideEffects: 'none',
      timeoutMs: 120_000,
      inputSchema: { type: 'object', additionalProperties: false, required: ['source'], properties: { source: { type: 'string', minLength: 1, maxLength: 16384 } } },
    },
    policy,
    async handler({ input, signal }, { invokeTool } = {}) {
      // Keep direct handler callers and transports without nested invocation fail-closed.
      if (!invokeTool) throw new ToolInputError({ message: 'Script execution is unavailable in this run.' });
      const source = (input as { source?: unknown } | null)?.source;
      if (typeof source !== 'string' || source.length === 0) throw new ToolInputError({ message: 'Supply a script body in source.' });
      try {
        return await runScript({ source, signal, invoke: call => {
          // The script can choose inputs and order, but only for the host's reviewed tool IDs.
          if (!allowed.has(call.toolId)) throw new ToolInputError({ message: 'This tool is unavailable in the script.' });
          return invokeTool(call, { requireReadOnly: true });
        } });
      } catch (error) {
        // Only interpreter failures are recast. Child refusals keep their executor evidence.
        if (error instanceof Error && error.name === 'ToolScriptError') throw new ToolInputError({ message: error.message });
        throw error;
      }
    },
  };
}
