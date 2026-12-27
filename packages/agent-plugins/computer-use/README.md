# Computer use

For a local chat MCP server, mount `createComputerUseRunMcpServer` from
`@jini-ai/agent-plugins/computer-use/rpc.mjs`. Supply `computerMcpTools` and your configured
`createComputerUseService` instance from `@jini-ai/computer-use`, the local MCP factory,
an authenticated `resolveCallContext(ctx)` binding that supplies the caller and the chat run's ID
and lifetime signal, and the host's visible input approval. Abort that lifetime signal whenever
the run succeeds, fails, or is cancelled.
The same service owns app grants, restricted apps, protected-screen handover, and audit records.
Start control from the host's app picker and connect its stop control and clipboard approval
to the service ports.

Mount `createComputerUseMcpServer` from `@jini-ai/agent-plugins/computer-use/rpc.mjs` with the host's
MCP factory, authenticated grant check, desktop driver, and human approval. The connector keeps
input scoped to a visible window. It suppresses accessibility values for protected fields and
requires approval for clicks, typing, keys, scrolling, dragging, window focus, and clipboard reads.

`createComputerUseDriver` in `desktop.mjs` adapts a host-owned native desktop driver MCP session.
Driver setup and platform permissions belong to the host. The optional sign-in hook opens
a user-visible host flow and returns status only.
