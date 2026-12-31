# Bundled OpenCode

Install `@jini-ai/opencode` in the Node server or Electron main process that owns chat.
Keep the existing own-key handler in apps that omit this dependency.

```ts
import { createBundledOpenCode } from '@jini-ai/opencode';
import { createAgentHarnessByokTurn } from '@jini-ai/daemon/http';

const turn = createAgentHarnessByokTurn({
  ...hostApprovalPorts,
  ...createBundledOpenCode({ mcpServers, tools }),
});
```

Supply the usual workspace, approval context and own-key request to the turn.
The harness relays credentials to the provider and exposes host tools over MCP.
Keep platform dependencies when installing. For Electron, unpack the publisher's
`opencode-*/bin` files and `@opencode-ai/plugin` package, preserving their
node_modules layout and executable bits. `bundledOpenCode()` resolves the native path.

OpenCode 1.19.6 is MIT licensed. Compressed publisher archives measure 64.0 MB
for macOS arm64 and 79.3 MB each for Linux x64 and its baseline variant.
An installer fetching both x64 variants downloads 158.7 MB before SDK dependencies.
