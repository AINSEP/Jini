# Jini Playground — web host

This Vite + React app is Jini's runnable browser reference host. It consumes
`@jini-ai/chat-react`, starts a real `@jini-ai/server` daemon, and adapts the daemon's durable
run/SSE protocol to the headless chat transport.

The visible runtime picker contains only agents returned by the daemon's live discovery
endpoint. It defaults to the first usable installed CLI and stays disabled when the daemon
reports none. A deterministic runner remains inside the example daemon as a transport-test
fixture, but it is not inserted into the user-facing agent list.

The right-hand chat is the self-contained `ChatPane` exported by
`@jini-ai/chat-react`. The package owns its `MessageList`, `Composer`,
`AgentRuntimePicker`, selection defaults, send/reset/cancel orchestration, and
activity derivation. This host supplies only environment data and adapters:
the daemon transport, live agent inventory, project run context, sample
prompts, and the outer-column positioning.

The daemon scans its PATH, reports unavailable agents, and returns each CLI's
discovered model and reasoning catalog. `POST /api/agents/rescan` explicitly
refreshes that daemon-owned cache. `ChatPane` forwards the selected agent,
model, and reasoning level into each daemon run.

From the repository root:

```sh
pnpm playground:web
```

To open the same renderer in Chrome and Electron together:

```sh
pnpm playground
```

## Approving a delete or a payment

When an agent wants to delete something or pay, the chat shows a card and waits. Only a signed-in
browser can answer it: open the sign-in link the daemon prints at boot
(`[Jini Playground] sign in to answer approval cards: …`) once per daemon run.

## Browser checks

On a runner with Playwright and a system Chromium, use the installed browser. This avoids
downloading a second Chromium and installing system dependencies during the run.

```sh
browser_path="$(command -v chromium)" || exit 1
CHROMIUM_PATH="$browser_path" JINI_REQUIRE_BROWSER_TESTS=1 npm test
```

Set `CHROMIUM_PATH` to the runner's compatible Chromium binary if its command has a different
name. `JINI_REQUIRE_BROWSER_TESTS=1` makes a missing browser or Playwright installation fail the
suite.

## Interactive replies

Use a CLI agent connected to the daemon. Ask it to read `chat_screens`,
then set `enabled` to true. On the next turn ask for a small expense form
with a submit button and a table. Submit it and check the ordinary chat
turn. The same tool turns screens off for subsequent turns. This preference
is shared by this playground daemon and persists across restarts. Images from HTTPS and host media are
allowed by default. See [host setup](../../packages/chat/SCREENS.md).

Check locally for form focus, table overflow, chart sizing, theme contrast,
and scroll position during streaming. This example adds no styles.
