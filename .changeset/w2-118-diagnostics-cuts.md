---
"@jini-ai/diagnostics": minor
---

Retire the unused support ZIP collector, log discovery, machine manifests and JSON bundle
redactors. Keep text redaction, path masking and credential scans. Remove unused diagnostic
type aliases and the server-log contributor's build-time source override.

Rendered public reads now require the host's shared browser pool. Renderer fallback sessions
expose one `settlingIncomplete` marker instead of timeout phase names; remove the ignored
`onSoftDeadline` option. Screenshot launcher compatibility and router fulfillment counts remain
because Tovu still uses those contracts. See development/cut-log/w2-118.md for the full ledger.
