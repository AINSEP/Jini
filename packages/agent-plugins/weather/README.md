# Weather

Activate the plugin and load `jini-agent-tools.json` through the agent-plugin lifecycle. The
forecast uses the host HTTP capability to geocode cities and retrieve National Weather Service
forecasts in the US or Open-Meteo forecasts elsewhere. Pass a two-letter country code for
cities outside the US. The host does not need to provision credentials.

To publish this tool on a separate MCP transport, import `createWeatherMcpServer` from
`@jini-ai/agent-plugins/weather/rpc.mjs`. Pass `createMcpToolServer` from
`@jini-ai/mcp/server/tool-server` and a dispatcher that binds `weather_forecast` to the activated
plugin's tool registration for the authenticated workspace.
