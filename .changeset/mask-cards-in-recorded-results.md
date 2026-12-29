---
"@jini-ai/core": patch
"@jini-ai/daemon": patch
"@jini-ai/chat": patch
"@jini-ai/agent-runtime": patch
"@jini-ai/platform": patch
---

Payment card numbers are now masked in recorded tool results, run failures, native tool events and saved tool history, while email addresses, phone numbers and ids stay readable. A card is also masked when its expiry date or security code follows it, and very long JSON results no longer overflow the card scan. New: `redactStandaloneCardNumbers` for this stricter card check (`redactCardNumbers` behaves as before), the `redactCards` redaction option, and `createHelperProcessSupervisor` to restart a helper process with backoff and a retry limit.
