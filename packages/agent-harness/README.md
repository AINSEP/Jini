# Agent Harness

Run a tool-using coding agent in a Node 22.19+ server or desktop main process. OpenCode
is the default engine, and its program for your platform installs with the package:

```sh
npm install @jini-ai/agent-harness
```

Nothing else has to be installed, and no install script has to run, so package managers that block
them by default, such as pnpm, work too. Keep optional dependencies: the program arrives as one.
`openCodeBinaryPath` runs another copy of OpenCode instead.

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
reused across calls on an instance and shut down by `dispose`.

In packaged Electron apps, unpack the publisher's `opencode-*/bin` files and the
`@opencode-ai/plugin` package with its runtime dependencies from ASAR, preserving their
node_modules layout and executable bits. `bundledOpenCode()` then resolves the native path.
`selectOpenCodeFiles` from `@jini-ai/platform/installer` keeps only the program of the target
platform. If the app places the executable elsewhere, pass its path as `openCodeBinaryPath`.

OpenCode 1.19.6 is MIT licensed. Compressed publisher archives measure 64.0 MB
for macOS arm64 and 79.3 MB each for Linux x64 and its baseline variant.
An installer fetching both x64 variants downloads 158.7 MB before SDK dependencies.

Pi runs in process. Both engines load user extensions and MCP
configuration by default. Set `loadUserConfig: false` to skip that discovery. Pass
`tools` and `mcpServers` to add host tools and servers. Extensions and host tools execute
with the privileges of their engine process.

Supply the existing `DeleteApprovalPort` as `deleteApproval` for interactive deletes.
Recognized deletes are refused without a port, and so are sends and posts without a
`personalToolApproval` port unless the host's `outbound` card setting is off. The shared detector inspects commands
and known native delete operations. It cannot infer the effects of an opaque external
script or tool.

## Chat sessions

Set `sessionDirectory` on the agent and `chatId` on a turn to keep one engine session per chat.
The next message resumes it with its tool calls and results, also from a new instance or after a
restart. `history` only seeds a new or missing session. If it no longer matches the stored one,
because an earlier message was edited or regenerated, the session starts again from `history`.
Call `deleteAgentHarnessSession({ sessionDirectory, chatId })` when the chat is deleted.

Only the session is stored: one JSON file per chat and engine, readable by its owner, with the API
key replaced. Generated configuration stays in the temporary directory. While OpenCode runs a
turn, its own database in that temporary directory can hold what a tool read, as before.
Without a chat id each turn is a new session.

## Attachments, limits and questions

A turn takes `attachments` (`name`, `mediaType`, base64 `data`). Text files are sent as text.
PNG, JPEG, GIF and WebP images need a model that reads images: set `imageInput` on the agent
(Pi otherwise asks its own model catalog). Other types, PDF included, fail the turn and name
the file.

`limits: { maxSteps, maxCostUsd }` are both unset by default. A step is one model reply. A turn that
needs another step past a limit ends with `{ reason: 'error', limit }`. The cost limit needs a
price: `modelCost` (dollars per million tokens), else Pi's catalog, or the models.dev catalog for
OpenCode. A turn with an unknown price fails when a cost limit is set.

When the model itself stops at its output limit, the turn ends with `{ reason: 'done', limit: 'maxOutputTokens' }`:
the last reply is cut off. A provider error that a retry cannot fix, such as a bad key, an unknown model or an
account with no credit, ends the turn at once with the provider's message. Rate limits and server errors are retried.

Set `questions` to an `AgentQuestionPort` to show the agent's questions to a person. Without it the
agent is told that nobody can answer.

## Models and reasoning

`reasoningEffort` is passed to the provider by both engines. A model that explicitly lacks reasoning or
lists other effort levels fails the turn before a provider request. Supply `loadCatalog` to reuse
a host catalog. Unknown models can still take an effort. Before an agent exists, the root entry
answers what a settings screen needs without loading an engine:

```ts
import { getModelInfo, listModels } from '@jini-ai/agent-harness';

const { models } = await listModels('anthropic', userApiKey);
const info = await getModelInfo('anthropic', 'claude-sonnet-4-5'); // reasoning, effortLevels, imageInput, cost
```

`getModelInfo` downloads the models.dev catalog on each call. A host that asks often keeps a copy from
`fetchModelCatalog` and passes it as `loadCatalog`.

## Approval cards

A card is asked for deleting, for paying or sending money, and for sending or posting to other
people, and follows the `deletion`, `spending` and `outbound` switches of the host's
`approvalCards` settings. Shell and patch deletes use
`deleteApproval`, as do host, MCP and plugin tools that delete. Payments use `spendApproval`
(`ToolSpendApproval`). Sends and posts use `personalToolApproval` (`PersonalToolApprovalPort`,
for example from `createAgentPermissionApprovals`), with `principalId` naming who is asked.
Without the port the call is refused. A host tool can declare
`sideEffects`. Other tools are read by their name and input with the repository's approval
classifier, so these are not detected: a payment made by a shell command or script, a delete or
payment inside an opaque tool whose name and input do not say so, and MCP annotations.

A host with rules of its own (publishing, say) passes `approvalPolicy`. It is asked only for calls Jini
would run directly, and can only add a card:

```ts
createAgentHarness({ ...options, approvalPolicy: ({ name, args }) => (name === 'publish_page' ? 'send' : undefined) });
```

It may be async. If it throws, the call is refused. Shell and patch commands keep their own delete check.

OpenCode's own `permission` rules, from the person's configuration, apply to the main agent and to
subagents, in new and resumed chats. What they deny is refused. A configured `ask` runs without a
question, apart from the cards above, and an `allow` does not skip a card.

## Instructions, stopping and environment

A turn's `systemPrompt` is added to the engine's own system prompt, with the API key removed.
Stopping a turn, or `dispose()`, also ends an OpenCode server that is still starting. `env` gives
the OpenCode server process an explicit environment instead of the host process's own. Pi runs
inside the host process.

## Chat BYOK

Bind `createAgentHarnessByokTurn` from `@jini-ai/daemon/http` to the host's existing Use API
request handler:

```ts
import { createBundledOpenCode } from '@jini-ai/agent-harness/opencode';
import { createAgentHarnessByokTurn } from '@jini-ai/daemon/http';

const turn = createAgentHarnessByokTurn({
  ...hostApprovalPorts,
  ...createBundledOpenCode({ mcpServers, tools, env }),
});
```

`createBundledOpenCode` finds the OpenCode program once and also takes `approvalPolicy` and
`openCodeBinaryPath`. The harness relays credentials to the provider and exposes host tools over
MCP. For Pi, pass `{ engine: 'pi', createAgent: createAgentHarness }` from `./pi`. Pass the
validated request's messages and provider credentials, the authorized workspace,
the request's abort signal, and its SSE writer. The host selects the engine when
it creates the handler.

Reuse the host's native delete card port and `readAgentBehavior` to apply the
existing missing-card setting for interactive turns. Pass `approvals: 'unattended'`
for unattended work. Set `sessionDirectory` on the handler and `chatId` on each request to keep
sessions. A request also takes `systemPrompt`, `principalId`, `attachments`, `limits`, `questions`
and `spendApproval`, and the handler takes `readApprovalCards` and `personalToolApproval`. A `traceSink` records status, tools, usage and errors through
the daemon's AI trace recorder.

## First publish

Publish the updated workspace dependencies first. Run **Pack first publish** with
`agent-harness`, download the tarball, and have a maintainer with npm scope access run
`npm publish <tarball> --access public`. Then configure the package's npm Trusted
Publisher for `AINSEP/Jini`, workflow filename `publish.yml`.
