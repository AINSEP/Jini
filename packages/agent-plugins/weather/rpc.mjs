import manifest from './plugin.json' with { type: 'json' };
import contribution from './jini-agent-tools.json' with { type: 'json' };

/** Mount the forecast over MCP using the host's @jini-ai/mcp server factory and gated dispatcher. */
export function createWeatherMcpServer({ createMcpToolServer, dispatch }) {
  const [{ name, description, inputSchema }] = contribution.tools;
  return createMcpToolServer({
    name: manifest.name,
    version: manifest.version,
    resolveBaseUrl: () => 'https://api.weather.gov',
    tools: [{
      name, description, inputSchema,
      annotations: { readOnlyHint: true },
      handler: ({ args, ctx }) => dispatch({ name, input: args, signal: ctx.signal }),
    }],
  });
}
