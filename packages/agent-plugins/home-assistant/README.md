# Home automation

Opt in by mounting `createHomeAssistantMcpServer` from `@jini-ai/agent-plugins/home-assistant/rpc.mjs`
with the host's `createMcpToolServer`, authenticated connection callback, and human approval callback.
The connector reads rooms, devices, entities, and state. Controls require operator confirmation over
the exact target and service parameters. Scenes and scripts only use explicit entity grants.

`createHomeAssistantConnection` in `connection.mjs` binds the host credential port, its saved endpoint
lookup, and a guarded WebSocket opener. Scope each port to the calling workspace and verify the host's
saved endpoint before opening a socket. Avoid redirecting authenticated sockets.

When showing a control grant, use the resource's `areaName` if present. If the option
carries the `may-affect-multiple-devices` warning code, tell the user in their language
that running the scene or script can affect several devices.
