# Embedded agent

Run a tool-using coding agent in a Node 22.19+ server or desktop main process. The root
entry defaults to Pi. The host supplies credentials and the working directory.

```ts
import { createEmbeddedAgent } from '@jini-ai/embedded-agent';

const agent = createEmbeddedAgent({
  provider: 'openai',
  apiKey: userApiKey,
  model: 'gpt-5.4',
  cwd: workspaceRoot,
});

await agent.run({
  prompt: 'Inspect the failing tests and fix the issue.',
  onEvent: ({ event, payload }) => sendRunEvent(event, payload),
});
```

Use `./pi` to select Pi directly. `provider` accepts `openai`, `anthropic`, `google`,
`openrouter`, or `openai-compatible`. For a compatible endpoint, supply its API root
as `baseUrl`, such as `http://localhost:11434/v1`. The host can also override native
provider API roots. Anthropic uses Messages, Google uses Gemini GenerateContent, and
OpenRouter uses Chat Completions. OpenAI uses Responses at its standard API root and
Chat Completions for a custom API root.

Pi starts with file and shell tools, installed user extensions, and configured MCP servers.
Project resources follow Pi's trust settings. Set `loadUserConfig: false` to skip
discovery of user extensions and MCP. Pass `tools` and `mcpServers` for host additions.
Sessions and provider credentials stay in memory. User extensions and host tools
are trusted Node code and run with the host's privileges.

Supply the existing `DeleteApprovalPort` as `deleteApproval` for interactive deletes.
Recognized shell deletes are refused without a port. The detector has the same limits
as the live agents' command inspection, including deletes hidden in an external script
or delegated to an opaque tool.

## Chat BYOK

Bind `createEmbeddedByokTurn({ createAgent: createEmbeddedAgent })` from
`@jini-ai/daemon/http` to the host's existing Use API request handler. Pass the
validated request's messages and provider credentials, the authorized workspace,
the request's abort signal, and its SSE writer. The host selects the engine when
it creates the handler. The default is Pi.

Reuse the host's native delete card port and `readAgentBehavior` to apply the
existing missing-card setting for interactive turns. Pass `approvals: 'unattended'`
for unattended work. A `traceSink` records status, tools, usage and errors through
the daemon's AI trace recorder.

## OpenCode

The official Node SDK for OpenCode 1.19.6 is an HTTP client. Its server helper launches
the separate `opencode serve` executable. The inline provider configuration is passed
through the environment inherited by shell tools. The auth mutation API persists
credentials, and loading user config can rewrite it. The SDK offers no provider
transport hook for memory-only credential injection. The `./opencode` entry reports
this limitation when selected. Pi installations require neither the SDK nor the binary.

## First publish

Publish the updated workspace dependencies first. Run **Pack first publish** with
`embedded-agent`, download the tarball, and have a maintainer with npm scope access run
`npm publish <tarball> --access public`. Then configure the package's npm Trusted
Publisher for `AINSEP/Jini`, workflow filename `publish.yml`.
