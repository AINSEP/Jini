import manifest from './plugin.json' with { type: 'json' };

/**
 * Mount the shared engine's tool definitions on a host-owned local MCP transport.
 * The host resolves the authenticated caller and supplies its configured computer-use service.
 */
export function createComputerUseRunMcpServer({ createMcpToolServer, computerMcpTools, service, resolveCallContext, approve }) {
  const tools = computerMcpTools().map(definition => ({
    ...definition,
    argumentNormalization: { schemaInput: true },
    async handler({ args, ctx }) {
      const signal = ctx.signal ?? new AbortController().signal;
      const context = await resolveCallContext(ctx);
      // The engine treats calls without a caller as trusted local operations.
      if (context?.caller == null) throw new Error('Desktop control requires an authenticated caller.');
      // A per-call cancel signal cannot release the shared desktop between chat tool calls.
      if (!context.run) throw new Error('Desktop control requires an active chat run.');
      const lifetime = AbortSignal.any([signal, context.run.signal]);
      lifetime.throwIfAborted();
      const operation = definition.name.slice('computer_'.length);
      // Keep host approval on input and let the service handle its dedicated clipboard approval.
      if (!definition.annotations.readOnlyHint && await approve({ operation, args, context, signal: lifetime }) !== true) {
        throw new Error('The desktop operation was not approved.');
      }
      lifetime.throwIfAborted();
      return service.run(operation, args, lifetime, context);
    },
  }));
  return createMcpToolServer({ name: manifest.name, version: manifest.version, resolveBaseUrl: () => 'http://localhost', tools });
}
