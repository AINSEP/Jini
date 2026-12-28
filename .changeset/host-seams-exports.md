---
"@jini-ai/observability": minor
"@jini-ai/http-kit": minor
"@jini-ai/core": minor
"@jini-ai/integrations": minor
"@jini-ai/agent-plugins": minor
"@jini-ai/cms": minor
"@jini-ai/chat": minor
"@jini-ai/devops": minor
---

Server log buffers take `redact`, `decode` and `maxMessageLength` and can be subscribed to; log files take `redact`; `readLogFileEntries` and `readStructuredLogRecord` are added. New: `createJsonConsoleLogger`, `createLocalIncidentReporter`, `createForwardingIncidentReporter`, `asyncRoute`, `addNullable`, `allowedOriginsFor`, `toAgentPluginToolId`, `confirmationChoiceInterrupt`, `createConfirmationDelivery`, `parseWhyCommentsDiff` and the lost-comment helpers. `extractPostPlainText` takes `maxChars` and `spacing`; `planMessageFork` takes `limits` and `buildForkSeed` a `sourceHref`. Defaults are unchanged.
