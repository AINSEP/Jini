---
'@jini-ai/core': minor
'@jini-ai/observability': patch
'@jini-ai/provider-plugins': patch
---

A tool call now reaches the local AI trace when it is asked for, with no end time, so a call waiting
on a person is visible while the run is still live. Sinks opt in with the new `toolStarted` method.
