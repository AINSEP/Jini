# Embedded agent

Run a tool-using coding agent in a Node 22.19+ server or desktop main process. OpenCode
is the default. The npm dependency includes the native server for supported platforms.

```ts
import { createEmbeddedAgent } from '@jini-ai/embedded-agent';

const agent = createEmbeddedAgent({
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
`@earendil-works/pi-ai@1.12.0` and load `./pi`. The root entry and `./opencode` select OpenCode.
A host with a persisted engine setting can resolve the implementation once:

```ts
const engine = hostSettings.engine ?? 'opencode';
const { createEmbeddedAgent } = engine === 'pi'
  ? await import('@jini-ai/embedded-agent/pi')
  : await import('@jini-ai/embedded-agent/opencode');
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
apps, unpack the native OpenCode executable from ASAR. If the app places it elsewhere,
pass its path as `openCodeBinaryPath`.

Pi runs in process with in-memory sessions. Both engines load user extensions and MCP
configuration by default. Set `loadUserConfig: false` to skip that discovery. Pass
`tools` and `mcpServers` to add host tools and servers. Extensions and host tools execute
with the privileges of their engine process.

Supply the existing `DeleteApprovalPort` as `deleteApproval` for interactive deletes.
Recognized deletes are refused without a port. The shared detector inspects commands
and known native delete operations. It cannot infer the effects of an opaque external
script or tool.

## Chat BYOK

Bind `createEmbeddedByokTurn({ createAgent: createEmbeddedAgent })` from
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
`embedded-agent`, download the tarball, and have a maintainer with npm scope access run
`npm publish <tarball> --access public`. Then configure the package's npm Trusted
Publisher for `AINSEP/Jini`, workflow filename `publish.yml`.
