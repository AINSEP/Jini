---
"@jini-ai/agent-runtime": patch
"@jini-ai/daemon": patch
---

Honor ACP session-restore capabilities. When restore is unavailable, start a new session with the full fallback transcript and a notice, or report a resume failure if no transcript was supplied. Use the advertised model configuration control or the legacy model method when the agent advertises a legacy model list. Keep the agent's default and warn once per session if model changes are unsupported.
