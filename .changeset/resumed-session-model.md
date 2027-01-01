---
"@jini-ai/core": minor
"@jini-ai/agent-runtime": minor
"@jini-ai/daemon": minor
---

Resume a session when the CLI lists no models, without switching its model.

- Pass the `model` a session's launch returned as `resumedModelId`. `default` resumes on the CLI default, and any other id is kept.
- With nothing saved, the model is read from the CLI's own record: Codex's thread index, or the `requestedModel` of a Claude Code transcript.
- If neither names a model, the launch is refused with `ResumedModelUnknownError` and the code `AGENT_RESUMED_MODEL_UNKNOWN`. Before, the daemon reported `AGENT_MODEL_UNRESOLVED` for this. A host can start a new session with the chat history.
