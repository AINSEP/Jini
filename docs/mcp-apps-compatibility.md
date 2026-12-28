# MCP Apps compatibility plan

Keep the existing sandboxed renderer as the compatibility baseline while
evaluating the standard extension. The shared engine already handles
`resources/read` for registered resources and teardown requests from mounted
views. A server tool can associate an MCP Apps HTML resource by declaring
`uiResourceUri`. The server advertises the extension when it hosts these
resources and includes the tool metadata for clients that advertise the
matching media type.

1. Record the client and server SDK versions and negotiate
   `io.modelcontextprotocol/ui` during initialization in both directions.
   Verify that ordinary tools and plain tool results still work when the peer
   omits the extension.
2. Associate each UI tool with its declared `_meta.ui.resourceUri`. Exercise
   tool discovery, resource reading, and the initial tool-input and tool-result
   notifications with a fixture server and an independent host. Keep the
   metadata and the returned resource URI in sync from one declaration.
3. Route third-party resources through the shared sandbox. Apply supported
   `_meta.ui.csp` directives under host policy and bind the renderer to the
   originating MCP connection. Route calls through the existing authority and
   approval checks for that connection. Exercise absent and invalid metadata
   and verify that text results remain usable.
4. Wire `ui/update-model-context` and `ui/message` to the active conversation.
   Apply the same authorization checks as the conversation's other inputs.
   Verify initial theme and live host-context updates. Advertise fullscreen and
   picture-in-picture only when the host implements them, and test teardown
   from every supported display mode.
5. Compare the current `@mcp-ui/client` renderer with `ext-apps` 2.x using the
   same fixtures. Test the latter with MCP SDK v2 and Zod 4 in isolation before
   proposing a shared dependency upgrade. Compare bundle cost, sandbox
   behavior, client binding, context updates, display modes, and teardown.
   Keep the existing renderer as the default until the candidate passes these
   checks. Remove direct renderer dependencies from downstream clients once
   their imports and bundle output confirm they use only the shared host.

Use fixture tests for capability negotiation, resource routing, and message
ordering. Repeat the rendering and display-mode checks with a real browser and
independent hosts that support MCP Apps before claiming interoperability.
