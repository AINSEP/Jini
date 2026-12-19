import manifest from './plugin.json' with { type: 'json' };
import contribution from './jini-agent-tools.json' with { type: 'json' };

/** The dispatcher must use the activated plugin's registration and the host approval policy. */
export function createApplyToJobsMcpServer({ createMcpToolServer, dispatch }) {
  return createMcpToolServer({
    name: manifest.name,
    version: manifest.version,
    resolveBaseUrl: () => 'https://boards-api.greenhouse.io',
    tools: contribution.tools.map(({ name, description, inputSchema, effect }) => ({
      name, description, inputSchema,
      annotations: { readOnlyHint: effect === 'read' },
      handler: ({ args, ctx }) => dispatch({ name, input: args, signal: ctx.signal }),
    })),
  });
}
