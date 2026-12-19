# Computer use

Mount `createComputerUseMcpServer` from `@jini-ai/agent-plugins/computer-use/rpc.mjs` with the host's
MCP factory, authenticated grant check, desktop driver, and human approval. The connector keeps
input scoped to a visible window. It suppresses accessibility values for protected fields and
requires approval for clicks, typing, keys, scrolling, dragging, window focus, and clipboard reads.

`createComputerUseDriver` in `desktop.mjs` adapts a host-owned native desktop driver MCP session.
Driver setup and platform permissions belong to the host. The optional sign-in hook opens
a user-visible host flow and returns status only.
