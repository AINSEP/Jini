# Agent Harness

Run a tool-using coding agent in a Node 22.19+ server or desktop main process. OpenCode
is the default engine. Its packages are optional, so install them with the harness:

```sh
npm install @jini-ai/agent-harness @opencode-ai/sdk@1.19.6 @opencode-ai/plugin@1.19.6 opencode-ai@1.19.6
```

`opencode-ai` includes the native server for supported platforms. A host that passes its own
`openCodeBinaryPath` does not need `opencode-ai`. A run without a needed package reports an
error that names it.

```ts
import { createAgentHarness } from '@jini-ai/agent-harness/opencode';

const agent = createAgentHarness({
  provider: 'openai',
  apiKey: userApiKey,
  model: 'gpt-5.4',
  cwd: workspaceRoot,
});

try {
  await agent.run({
    prompt: 'Inspect the failing tests and fix the issue.',
    onEvent: ({ event, payload }) => sendRunEvent(event, payload),
  });
} finally {
  await agent.dispose?.();
}
```

For the Pi engine, install `@earendil-works/pi-coding-agent@1.12.0` and
`@earendil-works/pi-ai@1.12.0` and load `./pi`. The root entry holds the shared types and loads
no engine.
A host with a persisted engine setting can resolve the implementation once:

```ts
const engine = hostSettings.engine ?? 'opencode';
const { createAgentHarness } = engine === 'pi'
  ? await import('@jini-ai/agent-harness/pi')
  : await import('@jini-ai/agent-harness/opencode');
```

`provider` accepts `openai`, `anthropic`, `google`, `openrouter`, and
`openai-compatible`. To use a compatible server, supply its API root as `baseUrl`,
such as `http://localhost:11434/v1`. The OpenAI provider uses Responses at the standard
API root and Chat Completions for custom API roots.

## Node and desktop hosts

OpenCode runs its file, shell, search and subagent tools in the bundled native server.
The server uses an isolated temporary configuration and a placeholder credential. The
key is applied by the Node process on the outbound provider request. The server is
reused across calls on an instance and shut down by `dispose`. In packaged Electron
apps, unpack the native OpenCode executable and `@opencode-ai/plugin` with its runtime
dependencies from ASAR. If the app places the executable elsewhere, pass its path as
`openCodeBinaryPath`.

Pi runs in process with in-memory sessions. Both engines load user extensions and MCP
configuration by default. Set `loadUserConfig: false` to skip that discovery. Pass
`tools` and `mcpServers` to add host tools and servers. Extensions and host tools execute
with the privileges of their engine process.

Supply the existing `DeleteApprovalPort` as `deleteApproval` for interactive deletes.
Recognized deletes are refused without a port. The shared detector inspects commands
and known native delete operations. It cannot infer the effects of an opaque external
script or tool.

## Chat BYOK

Bind `createAgentHarnessByokTurn({ createAgent: createAgentHarness })` from
`@jini-ai/daemon/http` to the host's existing Use API request handler. Pass the
validated request's messages and provider credentials, the authorized workspace,
the request's abort signal, and its SSE writer. The host selects the engine when
it creates the handler.

Reuse the host's native delete card port and `readAgentBehavior` to apply the
existing missing-card setting for interactive turns. Pass `approvals: 'unattended'`
for unattended work. A `traceSink` records status, tools, usage and errors through
the daemon's AI trace recorder.

## First publish

Publish the updated workspace dependencies first. Run **Pack first publish** with
`agent-harness`, download the tarball, and have a maintainer with npm scope access run
`npm publish <tarball> --access public`. Then configure the package's npm Trusted
Publisher for `AINSEP/Jini`, workflow filename `publish.yml`.
