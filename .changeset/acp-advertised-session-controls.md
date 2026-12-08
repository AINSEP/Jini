---
"@jini-ai/agent-runtime": patch
"@jini-ai/daemon": patch
---

Honor ACP session-restore capabilities. When a saved session cannot be reopened because the agent advertises neither resume nor load support, the host must supply the full transcript in `coldStartContext` to start a new session with a notice. Without that transcript, the run stops before prompting with `error.details.kind: 'resume_failed'` and `error.details.cause.reason: 'load_session_unsupported'`, instead of warning and starting without earlier turns.

Use the advertised model configuration control or the legacy model method when the agent advertises a legacy model list. Keep the agent's default and warn once per session if model changes are unsupported.
