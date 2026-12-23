---
"@jini-ai/agent-runtime": patch
"@jini-ai/server": patch
---

A failed CLI `--help` capability probe is no longer permanent. One slow or failed start turned the CLI's optional flags off until the process restarted. The run that hits the failure still runs without them; a later run probes again after a delay that doubles from 5 seconds to 10 minutes. A flag the CLI does not list stays cached as before.

Each failed probe is now reported with the agent id, the reason (timeout, exit code or spawn error) and a redacted detail, through the optional `onCapabilityProbeFailure` of `createNativeAgentRuntime` / `createHostedAgentRuntime`. The server preset logs it as a warning.
