---
"@jini-ai/chat": patch
---

Accepting a reused reply ID with a different request now throws `RunInputConflictError`
(`code: 'run_input_conflict'`, `runId` of the run that keeps the ID) instead of returning the old run.
An identical retry still returns the same run. "Different" means another agent, user message,
attachments, folders or queued inputs (the prompt, for clients that send no user message).

Hosts: catch it around `createRunAcceptance(...).accept` / `store.accept` and answer with a conflict
(for example HTTP 409) so the client can send again under a new ID.

`createDurableRunImport(...).importRun(...)` brings a host's finished runs into the store without
launching them.
