# Source map

| Area | Source |
|---|---|
| Node host interface and engine-neutral root | `src/index.ts`, `src/contracts.ts` |
| OpenCode subprocess, SDK and optional package loading | `src/opencode.ts`, `src/adapters/opencode/process.ts`, `src/adapters/opencode/packages.ts` |
| OpenCode isolated configuration and credential relay | `src/adapters/opencode/config.ts`, `src/adapters/opencode/relay.ts` |
| OpenCode events and delete approvals | `src/adapters/opencode/events.ts`, `src/adapters/opencode/turn.ts` |
| Pi SDK session, provider routing and extensions | `src/pi.ts`, `src/provider.ts`, `src/resources.ts`, `src/shell.ts` |
| Stored chat sessions | `src/sessions.ts`, `src/adapters/opencode/session.ts` |
| Attachments, turn limits and questions | `src/attachments.ts`, `src/limits.ts`, `src/adapters/opencode/usage.ts`, `src/questions.ts` |
| Delete and payment cards | `src/approvals.ts` |
| Model listing and model facts | `src/catalog.ts` (provider listing from `@jini-ai/agent-runtime`, facts from models.dev) |
| Provider response redaction | `src/transport.ts`, `src/stream-redaction.ts` |

Run event mapping and delete detection and review reuse the implementations in
`@jini-ai/agent-runtime`. The approval classifier, approval card settings, spend approval and question
shape come from `@jini-ai/core`. The standalone OpenCode CLI integration remains independent.
