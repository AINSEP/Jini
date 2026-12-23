---
"@jini-ai/core": minor
"@jini-ai/daemon": minor
"@jini-ai/agent-runtime": patch
---

`createRunLifecycle` takes an optional `readExactSecrets({ runId })`: the values it returns are masked in a
run's failure text, `finish()` reason, stderr events and MCP bridge probe output on top of the built-in
patterns. If it throws, the run goes on, the failure text is left out and `onInternalError` hears of it
once per run. While it is set, the end of a stderr chunk that could be the start of a secret is logged with
the next chunk or when the run ends.

Where failure text is cut to length, the word the cut broke is now left out too (`[cut]` when nothing else
remains), and text is redacted before the final cut. The run log's head and tail limit on agent stderr no
longer cuts through a word either. `@jini-ai/core/redaction` exports the cuts as
`keepTextStart`, `keepTextEnd` and `dropBrokenStart`.
