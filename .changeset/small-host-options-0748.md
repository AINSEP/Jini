---
"@jini-ai/chat": minor
"@jini-ai/agent-runtime": minor
"@jini-ai/admin": minor
---

- `ChatPane` and `Composer` take `workingDirectoryIcon`, a Remix Icon name for the composer's
  working-directory button. The default is still `folder-line`.
- `createMcpOnlyToolPolicy` takes `subagents: true`, which allows delegation and keeps every other native
  tool denied. The default is still off.
- The external driver reads `toolId`, `tool_id` and `name` as the id for `describe_tool`, and
  `max_results` as the limit for `search_tools`, like the MCP tool server.
