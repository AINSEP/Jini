# Source map

| Area | Source |
|---|---|
| Node host interface and engine selection | `src/index.ts`, `src/contracts.ts` |
| OpenCode subprocess and SDK | `src/opencode.ts`, `src/opencode/process.ts` |
| OpenCode isolated configuration and credential relay | `src/opencode/config.ts`, `src/opencode/relay.ts` |
| OpenCode events and delete approvals | `src/opencode/events.ts`, `src/opencode/turn.ts` |
| Pi SDK session, provider routing and extensions | `src/pi.ts`, `src/provider.ts`, `src/resources.ts`, `src/shell.ts` |
| Provider response redaction | `src/transport.ts`, `src/stream-redaction.ts` |

Run event mapping and delete detection and review reuse the implementations in
`@jini-ai/agent-runtime`. The standalone OpenCode CLI integration remains independent.
